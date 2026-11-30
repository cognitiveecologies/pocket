import { Router } from 'express';
import { z } from 'zod';

import { runExtraction } from '../ai/extract.ts';
import * as store from '../store.ts';

export const extractRouter = Router();

/**
 * "Extract key info", streamed the same way as a sort — the request can take
 * a few seconds and watching it think is the point. Ends with a `scraps`
 * event carrying whatever got saved (one general scrap, or one per
 * opportunity found), then `done`.
 */
extractRouter.post('/', async (req, res) => {
  const parsed = z.object({
    text: z.string().min(1).max(60_000),
    pocketId: z.string().nullable().optional(),
    note: z.string().nullable().optional(),
    allowApiFallback: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Paste some text to extract from.' }); return; }

  if (parsed.data.pocketId && !store.getPocket(parsed.data.pocketId)) {
    res.status(404).json({ error: 'Pocket not found.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  try {
    for await (const event of runExtraction({
      text: parsed.data.text,
      pocketId: parsed.data.pocketId ?? null,
      note: parsed.data.note,
      allowApiFallback: parsed.data.allowApiFallback ?? false,
    })) {
      send(event);
    }
  } catch (error) {
    send({ type: 'error', error: (error as Error).message });
  } finally {
    res.end();
  }
});
