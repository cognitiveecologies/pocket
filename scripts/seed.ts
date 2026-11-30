/**
 * Fills ./data with a small invented collection of scraps so every view has
 * something to show: the pockets, tags, search and the constellation map.
 *
 *   npm run seed
 *
 * Enrichment (summary and tags) is written directly, so no Claude call is needed for
 * that. Embeddings are computed locally; the first run downloads the ~130 MB
 * embedding model into data/models. Naming the constellations asks Claude once.
 * Without a Claude login the clusters are simply left unnamed.
 *
 * Refuses to touch a database that already has scraps in it.
 */
import { closeDb, openDb } from '../server/db.ts';
import * as store from '../server/store.ts';
import { embedPassages } from '../server/ingest/embed.ts';
import { recomputeMap } from '../server/map/layout.ts';

openDb();

if (store.listScraps({ pocketId: null, limit: 1 }).total > 0) {
  console.log('Pocket already has scraps in it — leaving it alone.');
  closeDb();
  process.exit(0);
}

const pockets = new Map(store.listPockets().map((p) => [p.name, p.id]));
const pocket = (name: string) => pockets.get(name) ?? null;

type Seed = { pocket: string; title?: string; body: string; summary: string; tags: string[]; entities?: string[]; sourceUrl?: string };

const SEEDS: Seed[] = [
  { pocket: 'Thesis', title: 'Maps as arguments', body: 'Every map makes a claim about what matters: what it leaves off is as much an argument as what it shows. Worth a section on silences in cartography.', summary: 'Maps argue through what they omit.', tags: ['cartography', 'argument', 'omission'] },
  { pocket: 'Thesis', body: 'Idea: compare a field guide with a novel as two ways of teaching attention. One names, the other lingers.', summary: 'Field guides and novels as two kinds of attention training.', tags: ['attention', 'field guides', 'novels'] },
  { pocket: 'Thesis', title: 'Source to chase', body: 'Look for histories of the herbarium: how pressing plants changed what botanists thought a species was.', summary: 'Herbarium history and the idea of a species.', tags: ['botany', 'history of science', 'sources'], entities: ['herbarium'] },
  { pocket: 'Thesis', body: 'Slow reading as a method, not a mood. What would a reading protocol look like if it borrowed from birdwatching?', summary: 'A reading method modelled on birdwatching.', tags: ['attention', 'method', 'birdwatching'] },
  { pocket: 'Creative Writing', title: 'Opening line', body: 'The lighthouse keeper kept a second logbook, for the ships that did not come.', summary: 'Story opening: a logbook for absent ships.', tags: ['opening lines', 'lighthouse', 'absence'] },
  { pocket: 'Creative Writing', body: 'Character: a cartographer who refuses to draw coastlines because they will not hold still.', summary: 'A cartographer who won’t draw coastlines.', tags: ['character', 'cartography', 'coastlines'] },
  { pocket: 'Creative Writing', body: 'Scene: two siblings sorting their grandmother’s seed packets, arguing over which ones are still alive.', summary: 'Siblings sorting old seed packets.', tags: ['scene', 'family', 'seeds'] },
  { pocket: 'Creative Writing', body: 'The sound a frozen lake makes at night: a long, descending whale-song. Use it somewhere.', summary: 'Image: the song of a freezing lake.', tags: ['image', 'winter', 'sound'] },
  { pocket: 'Work', title: 'Try next week', body: 'Start meetings by asking everyone for one thing they noticed since last time, before any agenda.', summary: 'Open meetings with a round of noticing.', tags: ['meetings', 'facilitation', 'attention'] },
  { pocket: 'Work', body: 'Running list — tools to evaluate: a whiteboard app with infinite canvas; a lightweight survey tool; a shared glossary.', summary: 'Tools to evaluate.', tags: ['tools', 'list'] },
  { pocket: 'Work', body: 'Write onboarding notes as a walk, not a manual: the order you would show someone around in person.', summary: 'Onboarding as a guided walk.', tags: ['onboarding', 'writing', 'documentation'] },
  { pocket: 'Work', title: 'Article', body: 'An essay on why checklists save lives in surgery and aviation, and where they fail.', summary: 'Checklists in high-stakes work.', tags: ['checklists', 'reading'], sourceUrl: 'https://en.wikipedia.org/wiki/Checklist' },
];

const created = SEEDS.map((s) => {
  const scrap = store.createScrap({
    pocketId: pocket(s.pocket),
    kind: s.sourceUrl ? 'link' : 'text',
    title: s.title ?? null,
    body: s.body,
    sourceUrl: s.sourceUrl ?? null,
  });
  store.saveEnrichment(scrap.id, {
    summary: s.summary,
    tags: s.tags,
    entities: s.entities ?? [],
    suggestedPocketId: null,
    model: 'seed',
  });
  return { id: scrap.id, text: [s.title, s.body].filter(Boolean).join('\n') };
});
console.log(`Created ${created.length} scraps. Embedding locally (the first run downloads the model)…`);

const vectors = await embedPassages(created.map((c) => c.text));
vectors.forEach((v, i) => store.saveEmbedding(created[i].id, v, 'bge-small-en-v1.5'));

const map = await recomputeMap();
console.log(`Map: ${map.stars} stars in ${map.clusters} constellations.`);
closeDb();
