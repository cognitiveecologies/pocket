import { z } from 'zod';

import * as store from '../store.ts';
import { runAgent } from './runtime.ts';
import { describeRunError, extractJson, POCKET_VOICE } from './prompts.ts';
import type { ExtractEvent, Scrap } from '../../shared/types.ts';

const EXTRACT_MODEL = 'claude-sonnet-4-5';

/**
 * "Extract key info" — a live, user-triggered call for the case a big paste
 * (typically an AI-generated message) has a lot of narration around a few
 * real facts. Unlike the background enrichment queue, this replaces the
 * scrap's body with the distilled version; the untouched original is kept in
 * `rawBody` rather than thrown away.
 *
 * A paste that lists several comparable things (trains, museums,
 * whatever) becomes ONE scrap with a clear, scannable title — never one
 * scrap per row. An earlier version did exactly that (one scrap per
 * "opportunity") and it was wrong: exploding a list into disconnected
 * fragments throws away the one thing that made it useful, the organizing
 * structure ("conferences with deadlines before Jan 1"). Each row is still its
 * own searchable item underneath that one note — `store.replaceListItems` —
 * so "good coastal routes with sleeper cabins" can still find a single row
 * without the note having to be about coastal routes specifically.
 *
 * Some notes are "running lists" a person keeps adding to (museums to
 * visit, say). Rather than forking a new note every time, extraction is
 * told what running lists already exist in the target pocket and can flag
 * that a new paste continues one — surfaced as a suggestion on the new scrap
 * (`suggestedMergeScrapId`), never auto-merged, so a wrong guess costs a
 * dismiss click rather than silently corrupting an existing list.
 */

const ListItemSchema = z.object({
  name: z.string(),
  detail: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

const NoteSchema = z.object({
  title: z.string(),
  note: z.string().nullable().optional(),
  items: z.array(ListItemSchema).optional(),
  /** The exact title of an existing list this continues, from the candidates given in the prompt — or null for a new note. */
  continuesTitle: z.string().nullable().optional(),
});

const ExtractionResultSchema = z.object({
  notes: z.array(NoteSchema).min(1),
});

function systemPrompt(existingLists: store.ExistingList[]): string {
  const today = new Date().toISOString().slice(0, 10);
  const candidates = existingLists.length > 0
    ? `\n\nEXISTING RUNNING LISTS already in this pocket — check whether this paste is clearly adding to one of these before deciding to start a new note:\n${
      existingLists.map((l) => `- "${l.title ?? 'Untitled'}" (${l.itemCount} items${l.sampleTags.length > 0 ? `; tags used: ${l.sampleTags.join(', ')}` : ''})`).join('\n')
    }\nOnly set "continuesTitle" when this is genuinely the same ongoing list (e.g. more museums for a "Museums to visit" list) — a topical overlap alone isn't enough, and it's fine to leave it null far more often than not.`
    : '';

  return `${POCKET_VOICE}

Today's date is ${today}. You are pulling the essential information out of a large paste — usually an AI-generated message with a lot of narration wrapped around a few real facts. Strip the filler. Resolve relative dates ("in three weeks", "next Friday") into an absolute YYYY-MM-DD using today's date.

Produce one or more NOTES. Almost always exactly one — split into more than one only when the paste covers genuinely unrelated topics. If the source text itself groups things into tiers or categories (e.g. "top routes" vs "next-tier routes"), that is NOT a reason to split: fold them into the same single note and use each item's own tags to carry that distinction instead. The whole point of a note is to be the one organizing thing everything else hangs off — never explode a list into one scrap per row.

Each note is:
- "title": short and scannable — someone should be able to tell what this note is at a glance without reading further. E.g. "Non-restrictive Night trains that book up before Jan 1", not "Notes" or "Untitled".
- "note": 1-3 short sentences of context worth keeping alongside the list (a caveat, a definition, why these were grouped) — or null if the title and items already say everything. Never restate what the items already show, never pad, never repeat the source's own hedging more than once.
- "items": if the text names several comparable things (trains, museums, people, whatever), one entry per thing:
  - "name": the thing itself, nothing else appended to it.
  - "detail": the one key fact about it, as a short phrase (a date, a stat, a location) — not a paragraph.
  - "tags": 2-4 short lowercase category words, reused consistently across items that share a property (always "coastal", never "coastal" on one item and "seaside" or "coast-hugging" on another) — this is what lets someone later search "good coastal routes" and find every matching item regardless of which note it's in.
  - "date": YYYY-MM-DD for the one relevant calendar date this item has (a deadline, a notification date, an event), or null if there isn't a clean one.
  Leave "items" empty when the text is just a fact or an answer, not a list of comparable things — put the condensed answer in "note" instead.
- "continuesTitle": the exact title of an existing list this paste is adding to, from the candidates below — or null.${candidates}

Return strict JSON only, no prose, no code fence:
{"notes": [{"title": "...", "note": "... or null", "items": [{"name": "...", "detail": "... or null", "tags": ["..."], "date": "YYYY-MM-DD or null"}], "continuesTitle": "... or null"}]}`;
}

export async function* runExtraction(opts: {
  text: string;
  pocketId: string | null;
  note?: string | null;
  allowApiFallback?: boolean;
}): AsyncGenerator<ExtractEvent> {
  const existingLists = store.findExistingLists(opts.pocketId);
  let resultText = '';

  for await (const event of runAgent({
    purpose: 'extract',
    prompt: `--- pasted text ---\n${opts.text.slice(0, 40_000)}`,
    systemPrompt: systemPrompt(existingLists),
    model: EXTRACT_MODEL,
    maxTurns: 1,
    allowApiFallback: opts.allowApiFallback,
  })) {
    if (event.type === 'text' && event.text) yield { type: 'text', text: event.text };
    if (event.type === 'result') {
      if (event.resultSubtype !== 'success') {
        yield { type: 'error', error: describeRunError(event.resultSubtype) };
        yield { type: 'done' };
        return;
      }
      resultText = event.resultText ?? '';
    }
  }

  const parsed = extractJson<unknown>(resultText);
  const result = parsed ? ExtractionResultSchema.safeParse(parsed) : null;
  if (!result?.success) {
    yield { type: 'error', error: 'Could not make sense of that — try again, or add it without extracting.' };
    yield { type: 'done' };
    return;
  }

  const listsByTitle = new Map(existingLists.map((l) => [(l.title ?? '').trim().toLowerCase(), l]));
  const scraps: Scrap[] = [];
  for (const note of result.data.notes) {
    const continuing = note.continuesTitle ? listsByTitle.get(note.continuesTitle.trim().toLowerCase()) : undefined;
    const scrap = store.createScrap({
      pocketId: opts.pocketId,
      kind: 'text',
      title: note.title,
      // Deterministic on purpose downstream (the item list itself is
      // rendered client-side from `items`, not baked into this string) — the
      // failure mode being fixed was formatting Claude re-wrote inconsistently
      // every time, and body here is just the short context blurb, if any.
      body: note.note?.trim() || '',
      rawBody: opts.text,
      note: opts.note ?? null,
      suggestedMergeScrapId: continuing?.id ?? null,
    });
    const items = note.items ?? [];
    if (items.length > 0) {
      store.replaceListItems(scrap.id, items.map((item) => ({
        name: item.name,
        detail: item.detail ?? null,
        tags: item.tags ?? [],
        date: item.date ?? null,
      })));
    }
    scraps.push(store.getScrap(scrap.id)!);
  }

  yield { type: 'scraps', scraps };
  yield { type: 'done' };
}
