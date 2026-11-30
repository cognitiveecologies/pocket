import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import * as store from '../store.ts';
import { DATA_DIR } from '../db.ts';
import { runAgentOnce, toAnthropicImageMime } from './runtime.ts';
import { extractJson, POCKET_VOICE } from './prompts.ts';
import { embedPassages } from '../ingest/embed.ts';
import type { Pocket, Scrap } from '../../shared/types.ts';

/**
 * The background tagging queue. Polls for scraps saved with
 * enrich_status='pending' and asks Claude (on Haiku — this runs constantly,
 * so it should spend as little of the subscription window as possible) for a
 * one-line summary, a handful of theme tags, any named entities, and which
 * pocket the scrap best fits.
 *
 * A scrap works fully before this ever runs — capture never waits on AI. If
 * Claude is unreachable, enrich_status stays pending (or becomes 'failed' and
 * is retried next pass); the scrap is simply not tagged or embedded yet.
 */

const ENRICH_MODEL = 'claude-haiku-4-5';

interface EnrichResult {
  summary: string | null;
  tags: string[];
  entities: string[];
  suggestedPocketId: string | null;
  description?: string; // images only
}

let running = false;
let timer: ReturnType<typeof setInterval> | null = null;

export function startEnrichmentQueue(intervalMs = 8000): void {
  if (timer) return;
  timer = setInterval(() => { void drainOnce(); }, intervalMs);
  void drainOnce();
}

export function stopEnrichmentQueue(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** One pass over pending scraps. Exported for tests and a manual "enrich now" route. */
export async function drainOnce(batchSize = 10): Promise<{ processed: number; failed: number }> {
  if (running) return { processed: 0, failed: 0 };
  running = true;
  let processed = 0;
  let failed = 0;
  try {
    const pending = store.pendingEnrichment(batchSize);
    if (pending.length === 0) return { processed: 0, failed: 0 };
    const pockets = store.listPockets(true);
    for (const scrap of pending) {
      try {
        await enrichOne(scrap, pockets);
        processed++;
      } catch (error) {
        console.error('[enrich] failed for', scrap.id, (error as Error).message);
        store.markEnrichmentFailed(scrap.id);
        failed++;
      }
    }
  } finally {
    running = false;
  }
  return { processed, failed };
}

function pocketMenu(pockets: Pocket[], excludeId: string | null): string {
  return pockets
    .filter((p) => p.id !== excludeId)
    .map((p) => `- ${p.id}: ${p.name}${p.description ? ` — ${p.description}` : ''}`)
    .join('\n') || '(no other pockets)';
}

const JSON_SHAPE = `Return strict JSON only, no prose, no code fence:
{"summary": "one sentence, under 20 words, in your own words",
 "tags": ["3-6 short lowercase theme words"],
 "entities": ["proper nouns mentioned: people, characters, projects, places — [] if none"],
 "suggestedPocketId": "the id of the best-fit pocket from the list, or null if none fits better than where it already is"}`;

async function enrichOne(scrap: Scrap, pockets: Pocket[]): Promise<void> {
  const menu = pocketMenu(pockets, scrap.pocketId);
  let result: EnrichResult | null;
  let embedText: string;

  if (scrap.kind === 'image' && scrap.filePath && scrap.mime) {
    const bytes = readFileSync(resolve(DATA_DIR, scrap.filePath));
    const prompt = `Describe this image and tag it for a personal idea-repository called Pocket.
${JSON_SHAPE.replace('"summary"', '"description": "1-3 sentences describing what is in the image, written so it can be found later by searching those words",\n "summary"')}

Pockets to choose from:
${menu}`;
    const { text, ok } = await runAgentOnce({
      purpose: 'enrich',
      model: ENRICH_MODEL,
      systemPrompt: POCKET_VOICE,
      prompt,
      images: [{ mediaType: toAnthropicImageMime(scrap.mime), base64: bytes.toString('base64') }],
      maxTurns: 1,
    });
    if (!ok) throw new Error('image enrichment call failed');
    result = extractJson<EnrichResult>(text);
    if (!result) throw new Error('could not parse image enrichment JSON');
    if (result.description) store.setScrapBody(scrap.id, result.description, scrap.title);
    embedText = result.description ?? scrap.title ?? '';
  } else {
    const content = [scrap.title, scrap.body, scrap.note].filter(Boolean).join('\n\n').trim();
    if (!content) {
      // Nothing to tag yet (e.g. a link whose fetch failed). Leave pending
      // rather than guessing — the next pass tries again.
      return;
    }
    const prompt = `Tag this scrap from a personal idea-repository called Pocket. It is a ${scrap.kind}.
${JSON_SHAPE}

Pockets to choose from:
${menu}

--- scrap content ---
${content.slice(0, 6000)}`;
    const { text, ok } = await runAgentOnce({
      purpose: 'enrich',
      model: ENRICH_MODEL,
      systemPrompt: POCKET_VOICE,
      prompt,
      maxTurns: 1,
    });
    if (!ok) throw new Error('enrichment call failed');
    result = extractJson<EnrichResult>(text);
    if (!result) throw new Error('could not parse enrichment JSON');
    embedText = content;
  }

  const suggestedPocketId = result.suggestedPocketId && pockets.some((p) => p.id === result!.suggestedPocketId)
    ? result.suggestedPocketId
    : null;

  store.saveEnrichment(scrap.id, {
    summary: result.summary ?? null,
    tags: Array.isArray(result.tags) ? result.tags.slice(0, 8) : [],
    entities: Array.isArray(result.entities) ? result.entities.slice(0, 12) : [],
    suggestedPocketId,
    model: ENRICH_MODEL,
  });

  if (embedText.trim()) {
    const [vector] = await embedPassages([embedText.slice(0, 4000)]);
    if (vector) store.saveEmbedding(scrap.id, vector, 'bge-small-en-v1.5');
  }
}
