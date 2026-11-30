import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import * as store from '../store.ts';

/**
 * What the "Sort your pocket" agent can see. Every tool here is read-only —
 * this agent never writes a scrap, moves it, or deletes it. It ends a turn by
 * calling `present_lens`, whose shape the route validates before anything is
 * saved; the scrap ids it names are checked against the real table rather
 * than trusted outright, so a hallucinated id just quietly drops out of the
 * group instead of breaking the view.
 */

const pocketRef = z.string().nullable().optional()
  .describe('A pocket id to restrict to, or omit/null to search across all pockets.');

function summarize(scraps: ReturnType<typeof store.getScraps>) {
  return scraps.map((s) => ({
    id: s.id,
    pocketId: s.pocketId,
    kind: s.kind,
    title: s.title,
    summary: s.enrichment?.summary ?? (s.body ? `${s.body.slice(0, 140)}${s.body.length > 140 ? '…' : ''}` : null),
    tags: s.enrichment?.tags ?? [],
    entities: s.enrichment?.entities ?? [],
    createdAt: s.createdAt,
    lastSeenAt: s.lastSeenAt,
  }));
}

export function makePocketReadServer() {
  const searchText = tool(
    'search_text',
    'Keyword search over every scrap (title, body, note, tags) using SQLite FTS5 syntax. Good for exact words, names, or phrases.',
    { query: z.string().describe('Keywords to search for.'), pocketId: pocketRef, limit: z.number().int().min(1).max(100).optional() },
    async (args) => {
      const { scraps } = store.listScraps({ pocketId: args.pocketId ?? undefined, q: args.query, limit: args.limit ?? 40 });
      return { content: [{ type: 'text', text: JSON.stringify(summarize(scraps)) }] };
    },
  );

  const searchSemantic = tool(
    'search_semantic',
    'Meaning-based search over every scrap using local embeddings — finds scraps that are conceptually related even without shared keywords. Good for vague or thematic requests ("ideas about loneliness").',
    { query: z.string(), pocketId: pocketRef, limit: z.number().int().min(1).max(50).optional() },
    async (args) => {
      const { embedQuery, cosine } = await import('../ingest/embed.ts');
      const queryVector = await embedQuery(args.query);
      const all = store.allEmbeddings();
      const scored = all
        .map((e) => ({ id: e.scrapId, score: cosine(queryVector, e.vector) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, (args.limit ?? 20) * 3); // over-fetch, then filter by pocket below
      let scraps = store.getScraps(scored.map((s) => s.id));
      if (args.pocketId) scraps = scraps.filter((s) => s.pocketId === args.pocketId);
      scraps = scraps.slice(0, args.limit ?? 20);
      return { content: [{ type: 'text', text: JSON.stringify(summarize(scraps)) }] };
    },
  );

  const filter = tool(
    'filter',
    'Filters scraps by pocket, date range, kind, tags, or named entities — use for requests like "everything from last summer" or "all my AI ideas" once you know the tag/entity vocabulary (see list_tags / list_entities).',
    {
      pocketId: pocketRef,
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD, inclusive.'),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD, inclusive.'),
      kind: z.enum(['text', 'link', 'image', 'file']).nullable().optional(),
      tags: z.array(z.string()).nullable().optional(),
      entities: z.array(z.string()).nullable().optional(),
      limit: z.number().int().min(1).max(300).optional(),
    },
    async (args) => {
      const scraps = store.filterScraps({
        pocketId: args.pocketId ?? undefined,
        from: args.from ?? undefined,
        to: args.to ?? undefined,
        kind: args.kind ?? undefined,
        tags: args.tags ?? undefined,
        entities: args.entities ?? undefined,
        limit: args.limit ?? 150,
      });
      return { content: [{ type: 'text', text: JSON.stringify(summarize(scraps)) }] };
    },
  );

  const forgotten = tool(
    'forgotten',
    'Scraps not looked at in the longest time, oldest first — use for "things I haven\'t looked at in a while" or "resurface something old".',
    { pocketId: pocketRef, limit: z.number().int().min(1).max(100).optional() },
    async (args) => {
      const scraps = store.forgottenScraps({ pocketId: args.pocketId ?? undefined, limit: args.limit ?? 20 });
      return { content: [{ type: 'text', text: JSON.stringify(summarize(scraps)) }] };
    },
  );

  const listTags = tool(
    'list_tags',
    'The tag vocabulary already in use, most common first. Check this before filtering by tag so you use real tags rather than guessing.',
    { pocketId: pocketRef },
    async (args) => {
      const tags = store.listTags(args.pocketId ?? undefined);
      return { content: [{ type: 'text', text: JSON.stringify(tags) }] };
    },
  );

  const listEntities = tool(
    'list_entities',
    'The named people/characters/projects/places already tagged, most common first. Check this to map a vague reference ("that character") onto a real name before filtering.',
    { pocketId: pocketRef },
    async (args) => {
      const entities = store.listEntities(args.pocketId ?? undefined);
      return { content: [{ type: 'text', text: JSON.stringify(entities) }] };
    },
  );

  const getScraps = tool(
    'get_scraps',
    'Full text of specific scraps by id, once you have decided which ones to include in the lens.',
    { ids: z.array(z.string()).min(1).max(100) },
    async (args) => {
      const scraps = store.getScraps(args.ids);
      const full = scraps.map((s) => ({
        id: s.id, pocketId: s.pocketId, kind: s.kind, title: s.title, body: s.body, note: s.note,
        createdAt: s.createdAt, tags: s.enrichment?.tags ?? [], entities: s.enrichment?.entities ?? [],
      }));
      return { content: [{ type: 'text', text: JSON.stringify(full) }] };
    },
  );

  const searchItems = tool(
    'search_items',
    `Structured search over the individual rows inside extracted notes — a train inside a "Night trains" note, a museum inside a "places to go" note, etc. Each row has its own name/detail/tags/date rather than being buried in prose, so this is precise where search_text is guesswork: use it for anything list-shaped — trains, museums, deadlines, "who/what qualifies". Today's date is ${new Date().toISOString().slice(0, 10)}; pass dateFrom to exclude rows whose date has already passed.`,
    {
      pocketId: pocketRef,
      keywords: z.array(z.string()).nullable().optional()
        .describe('Words to match against each row\'s name, detail and tags — every keyword must match somewhere on a row. E.g. ["coastal", "sleeper"] for "good coastal routes with sleeper cabins".'),
      dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD — excludes rows dated earlier than this.'),
      dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async (args) => {
      const matches = store.searchListItems({
        pocketId: args.pocketId ?? undefined,
        keywords: args.keywords ?? undefined,
        dateFrom: args.dateFrom ?? undefined,
        dateTo: args.dateTo ?? undefined,
        limit: args.limit,
      });
      return { content: [{ type: 'text', text: JSON.stringify(matches) }] };
    },
  );

  const listPockets = tool(
    'list_pockets',
    'The pockets that exist, with their descriptions.',
    {},
    async () => {
      const pockets = store.listPockets().map((p) => ({ id: p.id, name: p.name, description: p.description, scrapCount: p.scrapCount }));
      return { content: [{ type: 'text', text: JSON.stringify(pockets) }] };
    },
  );

  const presentLens = tool(
    'present_lens',
    'Call this exactly once, as your final action, to present the sorted result. Group what you found under short headings; every scrap id and item id must come from a tool result above, never invented. Use scrapIds for whole notes and itemRefs for individual search_items rows you want shown as themselves — e.g. for "good coastal routes with sleeper cabins", show just the matching rows as itemRefs rather than dumping the whole running list scrapIds would show.',
    {
      title: z.string().describe('A short title for this sort, shown at the top of the view.'),
      groups: z.array(z.object({
        heading: z.string(),
        note: z.string().nullable().optional().describe('One optional sentence of context for this group.'),
        scrapIds: z.array(z.string()).optional().describe('Whole scraps/notes to show in full.'),
        itemRefs: z.array(z.object({
          scrapId: z.string().describe('The note this row lives in (from search_items).'),
          itemId: z.string().describe('The row itself (from search_items).'),
        })).optional().describe('Individual rows from search_items to show on their own, not their whole parent note.'),
      }).refine((g) => (g.scrapIds?.length ?? 0) + (g.itemRefs?.length ?? 0) > 0, 'A group needs at least one scrap or item.')).min(1),
    },
    async (args) => {
      return { content: [{ type: 'text', text: `Presented "${args.title}" with ${args.groups.length} group(s).` }] };
    },
  );

  return createSdkMcpServer({
    name: 'pocket',
    version: '1.0.0',
    tools: [searchText, searchSemantic, filter, forgotten, listTags, listEntities, getScraps, searchItems, listPockets, presentLens],
  });
}

export const POCKET_TOOL_NAMES = [
  'mcp__pocket__search_text',
  'mcp__pocket__search_semantic',
  'mcp__pocket__filter',
  'mcp__pocket__forgotten',
  'mcp__pocket__list_tags',
  'mcp__pocket__list_entities',
  'mcp__pocket__get_scraps',
  'mcp__pocket__search_items',
  'mcp__pocket__list_pockets',
  'mcp__pocket__present_lens',
];
