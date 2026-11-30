import * as store from '../store.ts';
import { runAgentOnce } from './runtime.ts';
import { POCKET_VOICE } from './prompts.ts';

const MODEL = 'claude-haiku-4-5';

/**
 * "This looks like it belongs on an existing list" — a short paste (a bare
 * museum name, a publication name) is often not a note in its own
 * right but one more row for a running list already sitting in the pocket.
 * Checked before capture, not after: unlike enrichment, the point is to
 * offer the choice while the user is still in Add to pocket, not to tag
 * something after the fact.
 *
 * Two-tier on purpose so an ordinary short paste into a pocket with no
 * running lists costs nothing: `findExistingLists` is a plain query, and the
 * live call only happens once there's actually something to check against.
 */
export async function suggestListForShortText(
  text: string, pocketId: string | null,
): Promise<{ scrapId: string; title: string } | null> {
  const candidates = store.findExistingLists(pocketId);
  if (candidates.length === 0) return null;

  const prompt = `Short pasted text: "${text}"

Existing running lists in this pocket:
${candidates.map((c) => `- "${c.title ?? 'Untitled'}"${c.sampleTags.length > 0 ? ` (tags used: ${c.sampleTags.join(', ')})` : ''}`).join('\n')}

Does this short text name one new thing of the same kind already on one of these lists — the way a new museum name belongs on a "Museums to visit" list? Reply with EXACTLY that list's title, copied verbatim, and nothing else. If it doesn't clearly belong on any of them, reply with exactly: no`;

  const { text: resultText, ok } = await runAgentOnce({
    purpose: 'list_match',
    prompt,
    systemPrompt: POCKET_VOICE,
    model: MODEL,
    maxTurns: 1,
  });
  if (!ok) return null;

  const cleaned = resultText.trim().replace(/^["']|["']$/g, '');
  if (!cleaned || cleaned.toLowerCase() === 'no') return null;

  const match = candidates.find((c) => (c.title ?? '').trim().toLowerCase() === cleaned.toLowerCase());
  return match ? { scrapId: match.id, title: match.title ?? 'Untitled' } : null;
}
