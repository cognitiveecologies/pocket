import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';

import * as store from '../store.ts';
import { fetchLinkMeta, isBareUrl } from '../ingest/link.ts';
import { isSupportedDocument, isSupportedImage, saveUpload } from '../ingest/files.ts';
import { suggestListForShortText } from '../ai/suggestList.ts';

export const captureRouter = Router();

/**
 * Checked from Add to pocket for a short paste, before anything is saved —
 * "this looks like it belongs on an existing list" wants to be a choice the
 * user makes at capture time, not a suggestion that shows up after the fact.
 * No side effects: returns a match or null, and the client decides what
 * happens next (append to that list, or just capture normally).
 */
captureRouter.post('/list-match', async (req, res) => {
  const parsed = z.object({ text: z.string().min(1).max(500), pocketId: z.string().nullable().optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid request.' }); return; }
  try {
    const match = await suggestListForShortText(parsed.data.text, parsed.data.pocketId ?? null);
    res.json(match);
  } catch (error) {
    // Fails open — a broken suggestion check should never block capture.
    console.error('[list-match]', error);
    res.json(null);
  }
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

const CaptureFields = z.object({
  pocketId: z.string().nullable().optional(),
  text: z.string().optional(),
  note: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
});

/**
 * The one door everything comes in through: the Add-to-pocket button, a
 * paste, or a drop. Text and links save instantly with no AI on the path;
 * a file is written to disk and its text pulled out synchronously (it has to
 * be, to search on immediately); a link's page metadata is fetched in the
 * background so pasting a URL never waits on the network. Tagging always
 * happens later, in the enrichment queue.
 */
captureRouter.post('/', upload.single('file'), async (req, res) => {
  const parsed = CaptureFields.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid capture.' }); return; }
  const { pocketId, note, title } = parsed.data;
  const text = parsed.data.text?.trim() ?? '';

  if (pocketId) {
    const pocket = store.getPocket(pocketId);
    if (!pocket) { res.status(404).json({ error: 'Pocket not found.' }); return; }
  }

  // A file upload wins over any accompanying text.
  if (req.file) {
    const mime = req.file.mimetype || 'application/octet-stream';
    if (!isSupportedImage(mime) && !isSupportedDocument(mime)) {
      res.status(415).json({ error: `Unsupported file type: ${mime}` });
      return;
    }
    const saved = await saveUpload(req.file.buffer, req.file.originalname, mime);
    const scrap = store.createScrap({
      pocketId: pocketId ?? null,
      kind: isSupportedImage(mime) ? 'image' : 'file',
      title: title || req.file.originalname,
      body: saved.extractedText,
      note: note ?? null,
      filePath: saved.filePath,
      mime,
    });
    res.status(201).json(scrap);
    return;
  }

  if (!text) { res.status(400).json({ error: 'Nothing to save — paste some text, a link, or attach a file.' }); return; }

  if (isBareUrl(text)) {
    const scrap = store.createScrap({
      pocketId: pocketId ?? null,
      kind: 'link',
      title: title || null,
      body: '',
      note: note ?? null,
      sourceUrl: text,
    });
    res.status(201).json(scrap);

    // Fire-and-forget: fills in the title/excerpt a moment after the scrap
    // exists, so pasting a link is never blocked on fetching it.
    void fetchLinkMeta(text).then((meta) => {
      const body = [meta.description, meta.excerpt].filter(Boolean).join('\n\n');
      if (body || meta.title) store.setScrapBody(scrap.id, body, meta.title ?? scrap.title);
    });
    return;
  }

  const scrap = store.createScrap({
    pocketId: pocketId ?? null,
    kind: 'text',
    title: title || null,
    body: text,
    note: note ?? null,
  });
  res.status(201).json(scrap);
});
