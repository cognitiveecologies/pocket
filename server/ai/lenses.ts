import * as store from '../store.ts';
import { getSetting, setSetting } from '../db.ts';
import { runAgentOnce } from './runtime.ts';
import { extractJson, POCKET_VOICE } from './prompts.ts';
import type { Lens, SuggestedLens } from '../../shared/types.ts';

/**
 * Suggested sorts, per pocket. These are lightweight *definitions* — a title
 * and a prompt — not pre-computed groups: running one is exactly a "Sort your
 * pocket" call with that prompt, kept cheap up front and only spent when
 * actually opened. Cached as `lenses` rows with kind='suggested' and empty
 * groups; clicking one runs it through the same sort pipeline as a typed
 * request.
 */

const SUGGEST_MODEL = 'claude-haiku-4-5';
const GROWTH_THRESHOLD = 1.25; // refresh once the pocket has grown 25% since last suggested

function seedCountKey(pocketId: string): string {
  return `suggested_seed_count:${pocketId}`;
}

export function getSuggestedLenses(pocketId: string): Lens[] {
  return store.listLenses(pocketId, 'suggested');
}

/** Refreshes suggestions if stale (or none exist), otherwise returns the cache untouched. */
export async function ensureSuggestedLenses(pocketId: string, force = false): Promise<Lens[]> {
  const pocket = store.getPocket(pocketId);
  if (!pocket) return [];

  const existing = getSuggestedLenses(pocketId);
  const seedCount = Number(getSetting(seedCountKey(pocketId)) ?? '0');
  const stale = existing.length === 0 || pocket.scrapCount >= seedCount * GROWTH_THRESHOLD + 3;

  if (!force && !stale) return existing;
  if (pocket.scrapCount === 0) return existing; // nothing to suggest from yet

  const suggestions = await generateSuggestions(pocketId);
  if (suggestions.length === 0) return existing;

  for (const old of existing) store.deleteLens(old.id);
  const saved = suggestions.map((s) =>
    store.saveLens({ pocketId, prompt: s.prompt, title: s.title, kind: 'suggested', groups: [] }),
  );
  setSetting(seedCountKey(pocketId), String(pocket.scrapCount));
  return saved;
}

async function generateSuggestions(pocketId: string): Promise<SuggestedLens[]> {
  const pocket = store.getPocket(pocketId)!;
  const tags = store.listTags(pocketId).slice(0, 20).map((t) => t.tag);
  const entities = store.listEntities(pocketId).slice(0, 20).map((e) => e.entity);
  const recent = store.listScraps({ pocketId, limit: 12, order: 'newest' }).scraps
    .map((s) => s.enrichment?.summary ?? s.title ?? s.body.slice(0, 100))
    .filter(Boolean);

  const prompt = `Pocket: "${pocket.name}"${pocket.description ? ` — ${pocket.description}` : ''}

Tags in use: ${tags.join(', ') || '(none yet)'}
Named entities in use: ${entities.join(', ') || '(none yet)'}
A sample of recent scraps:
${recent.map((r) => `- ${r}`).join('\n') || '(none yet)'}

Suggest 4-6 genuinely useful ways to sort or resurface this pocket's contents — specific to what is actually in it, not generic advice. Each suggestion is a short chip title plus the plain-language request it would run (as if the user typed it into a "sort your pocket" box).

Return strict JSON only: {"suggestions": [{"title": "short chip label", "prompt": "the request to run"}]}`;

  const { text, ok } = await runAgentOnce({
    purpose: 'lens',
    model: SUGGEST_MODEL,
    systemPrompt: POCKET_VOICE,
    prompt,
    maxTurns: 1,
  });
  if (!ok) return [];
  const parsed = extractJson<{ suggestions: SuggestedLens[] }>(text);
  return parsed?.suggestions?.filter((s) => s.title && s.prompt).slice(0, 6) ?? [];
}
