/**
 * Shared between server and client — imported by both with a relative path,
 * no codegen. Keep this file free of server-only or browser-only imports.
 */

export type ScrapKind = 'text' | 'link' | 'image' | 'file';
export type EnrichStatus = 'pending' | 'done' | 'failed' | 'skipped';

export interface Pocket {
  id: string;
  name: string;
  description: string | null;
  hue: number;
  sortOrder: number;
  archivedAt: string | null;
  createdAt: string;
  scrapCount: number;
}

export interface Scrap {
  id: string;
  pocketId: string | null;
  kind: ScrapKind;
  title: string | null;
  body: string;
  /** The untouched original paste, kept only when "extract key info" replaced body with a distilled version. */
  rawBody: string | null;
  note: string | null;
  sourceUrl: string | null;
  filePath: string | null;
  mime: string | null;
  enrichStatus: EnrichStatus;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  seenCount: number;
  deletedAt: string | null;
  enrichment: Enrichment | null;
  /** The rows inside an extracted note (each train/museum/whatever), empty for an ordinary scrap. */
  items: ListItem[];
  /** Set by extraction when this looks like a continuation of an existing running list — not auto-merged, just suggested. */
  suggestedMergeScrapId: string | null;
  /** The target's title, resolved live on every fetch so the chip never shows a stale name. Null if the target no longer exists. */
  suggestedMergeTitle: string | null;
  /** Set when an external app (named in processedBy) has copied this scrap elsewhere — the scrap itself is untouched, just marked spoken for. */
  processedAt: string | null;
  processedBy: string | null;
}

export interface Enrichment {
  scrapId: string;
  summary: string | null;
  tags: string[];
  entities: string[];
  suggestedPocketId: string | null;
  model: string;
  createdAt: string;
}

/**
 * One row inside an extracted note — a train, a museum, a person,
 * whatever the paste turned out to be a list of. Deliberately not "one
 * scrap per item": the note's own title ("Night trains with results before
 * Jan 1") is the organizing structure, and an item only makes sense read
 * alongside it — but each item still carries its own searchable fields so a
 * cross-cutting search ("good coastal routes with sleeper cabins") can find
 * it regardless of which note it lives in.
 */
export interface ListItem {
  id: string;
  scrapId: string;
  /** Preserves the order Claude produced them in — not alphabetical, not re-sorted. */
  position: number;
  name: string;
  /** The one key fact about it, as a short phrase — a date, a stat, a location. Free text on purpose. */
  detail: string | null;
  /** Short lowercase labels — category/theme words a cross-cutting search would use. */
  tags: string[];
  /** YYYY-MM-DD, whatever the one relevant calendar date for this item is (a deadline, a notification date, an event) — or null. */
  date: string | null;
  createdAt: string;
}

export type LensKind = 'suggested' | 'saved' | 'adhoc';

export interface LensItemRef {
  scrapId: string;
  itemId: string;
}

export interface LensGroup {
  heading: string;
  note: string | null;
  scrapIds: string[];
  /** A search_items match the agent wants shown as itself, not buried inside its whole parent note. */
  itemRefs: LensItemRef[];
}

export interface Lens {
  id: string;
  pocketId: string | null;
  prompt: string;
  title: string | null;
  kind: LensKind;
  groups: LensGroup[];
  createdAt: string;
  refreshedAt: string;
}

export interface SuggestedLens {
  title: string;
  prompt: string;
}

export interface MapStar {
  scrapId: string;
  pocketId: string | null;
  x: number;
  y: number;
  z: number;
  clusterId: string | null;
  title: string | null;
  summary: string | null;
  kind: ScrapKind;
  createdAt: string;
  lastSeenAt: string;
}

export interface MapEdge {
  a: string;
  b: string;
  weight: number;
}

export interface Constellation {
  id: string;
  name: string;
  blurb: string | null;
  starIds: string[];
  computedAt: string;
}

export interface MapData {
  stars: MapStar[];
  edges: MapEdge[];
  constellations: Constellation[];
  computedAt: string | null;
  stale: boolean;
}

export type RunCredential = 'subscription' | 'api';
export type RunPurpose = 'enrich' | 'sort' | 'lens' | 'constellation' | 'extract' | 'list_match';

export interface RunSummary {
  total: number;
  onSubscription: number;
  onApiKey: number;
  failed: number;
}

export interface SortEvent {
  type: 'text' | 'lens' | 'done' | 'error';
  text?: string;
  lens?: Lens;
  error?: string;
}

export interface ExtractEvent {
  type: 'text' | 'scraps' | 'done' | 'error';
  text?: string;
  scraps?: Scrap[];
  error?: string;
}
