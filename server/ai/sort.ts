import { z } from 'zod';

import * as store from '../store.ts';
import { runAgent } from './runtime.ts';
import { POCKET_VOICE, describeRunError } from './prompts.ts';
import { makePocketReadServer, POCKET_TOOL_NAMES } from '../tools/pocket.ts';
import type { LensGroup, SortEvent } from '../../shared/types.ts';

const SORT_MODEL = 'claude-sonnet-4-5';

const PresentLensArgs = z.object({
  title: z.string(),
  groups: z.array(z.object({
    heading: z.string(),
    note: z.string().nullable().optional(),
    scrapIds: z.array(z.string()).optional(),
    itemRefs: z.array(z.object({ scrapId: z.string(), itemId: z.string() })).optional(),
  })).min(1),
});

function systemPromptFor(pocketId: string | null, pocketName: string | null): string {
  const scope = pocketId
    ? `You are sorting the "${pocketName}" pocket specifically. Default your tool calls to pocketId "${pocketId}" unless the request clearly asks across every pocket.`
    : 'You are sorting across every pocket at once.';
  const today = new Date().toISOString().slice(0, 10);
  return `${POCKET_VOICE}

${scope}

Today's date is ${today}.

The user will describe, in their own words, how they want their scraps pulled out and grouped — by theme, by character, by how long ago something was added, by how long it has sat unread, or anything else. Use the search/filter/forgotten/list tools to find real scraps; check list_tags and list_entities before guessing at a tag or a name.

For anything list-shaped — trains, museums, deadlines, "who/what qualifies" ("show me small museums open on Mondays", "good coastal routes with sleeper cabins", "what's due this month") — use search_items rather than search_text or filter. Extracted notes hold their rows as real fields (name, detail, tags, date) rather than prose you'd have to guess-match; pass keywords for the terms that matter (a subject, a category, "early action") and dateFrom=today's date to exclude rows already in the past unless the user is asking about historical ones.

Then call present_lens exactly once with 2-8 groups, each with a short heading. A group can hold whole scraps (scrapIds) or individual rows from search_items (itemRefs) — use itemRefs whenever the request is really about specific rows cutting across running lists ("good coastal routes with sleeper cabins" should show just those rows, not every running list they happen to live in), and scrapIds for everything else. Do not invent scrap or item ids. Prefer fewer, well-chosen results per group over dumping everything you found.`;
}

/**
 * Streams a "Sort your pocket" run: text as Claude reasons/narrates, then a
 * final `lens` event once `present_lens` is called and validated, then
 * `done`. The route relays each event to the client over SSE.
 */
export async function* runSort(opts: {
  prompt: string;
  pocketId: string | null;
  allowApiFallback?: boolean;
}): AsyncGenerator<SortEvent> {
  const pocket = opts.pocketId ? store.getPocket(opts.pocketId) : null;
  const server = makePocketReadServer();

  let sawLens = false;

  for await (const event of runAgent({
    purpose: 'sort',
    prompt: opts.prompt,
    systemPrompt: systemPromptFor(opts.pocketId, pocket?.name ?? null),
    model: SORT_MODEL,
    mcpServers: { pocket: server },
    allowedTools: POCKET_TOOL_NAMES,
    maxTurns: 20,
    allowApiFallback: opts.allowApiFallback,
  })) {
    if (event.type === 'text' && event.text) {
      yield { type: 'text', text: event.text };
    }

    if (event.type === 'tool_call' && event.toolName?.endsWith('present_lens')) {
      const parsed = PresentLensArgs.safeParse(event.toolInput);
      if (!parsed.success) continue;

      // Real scrap ids and item ids only — a hallucinated one just drops out
      // of its group rather than breaking the view. A group left with
      // nothing at all is dropped too. Fetched once, up front, since an
      // itemRef's own parent scrap has to come along for the client to read
      // the live item off it.
      const allScrapIds = [...new Set(parsed.data.groups.flatMap((g) => [
        ...(g.scrapIds ?? []),
        ...(g.itemRefs ?? []).map((r) => r.scrapId),
      ]))];
      const scrapsById = new Map(store.getScraps(allScrapIds).map((s) => [s.id, s]));

      const groups: LensGroup[] = parsed.data.groups
        .map((g) => {
          const scrapIds = (g.scrapIds ?? []).filter((id) => scrapsById.has(id));
          const itemRefs = (g.itemRefs ?? []).filter((ref) => {
            const scrap = scrapsById.get(ref.scrapId);
            return scrap?.items.some((i) => i.id === ref.itemId) ?? false;
          });
          return { heading: g.heading, note: g.note ?? null, scrapIds, itemRefs };
        })
        .filter((g) => g.scrapIds.length > 0 || g.itemRefs.length > 0);

      if (groups.length === 0) continue;

      const lens = store.saveLens({
        pocketId: opts.pocketId,
        prompt: opts.prompt,
        title: parsed.data.title,
        kind: 'adhoc',
        groups,
      });

      // Opening a lens counts as looking at everything it surfaces — an
      // item-only reference still touches its parent scrap, since that's
      // what actually holds `lastSeenAt`.
      store.touchScraps([...new Set(groups.flatMap((g) => [...g.scrapIds, ...g.itemRefs.map((r) => r.scrapId)]))]);

      sawLens = true;
      yield { type: 'lens', lens };
    }

    if (event.type === 'result') {
      if (event.resultSubtype !== 'success' && !sawLens) {
        yield { type: 'error', error: describeRunError(event.resultSubtype) };
      }
      yield { type: 'done' };
    }
  }
}
