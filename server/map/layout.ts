import { UMAP } from 'umap-js';

import * as store from '../store.ts';
import { cosine } from '../ingest/embed.ts';
import { nameConstellations } from '../ai/constellations.ts';
import type { MapEdge } from '../../shared/types.ts';

/**
 * The constellation pipeline: embeddings -> 3D positions (UMAP) -> clusters
 * (k-means) -> nearest-neighbor edges -> named constellations (Claude).
 * Runs as one batch job, not per-request — the map view reads whatever
 * `store.getMapData` last computed, and this is what recomputes it.
 */

const NEIGHBORS_PER_STAR = 5;
const SIMILARITY_THRESHOLD = 0.5;

export async function recomputeMap(): Promise<{ stars: number; clusters: number }> {
  const embeddings = store.allEmbeddings();
  if (embeddings.length === 0) return { stars: 0, clusters: 0 };

  const ids = embeddings.map((e) => e.scrapId);
  const vectors = embeddings.map((e) => Array.from(e.vector));

  const positions = layout3d(vectors);
  const k = clusterCount(vectors.length);
  const assignments = kmeans(vectors, k);

  const clusterIds = assignments.map((a) => `c${a}`);
  store.saveMapLayout(
    ids.map((id, i) => ({ scrapId: id, x: positions[i][0], y: positions[i][1], z: positions[i][2], clusterId: clusterIds[i] })),
  );

  const edges = nearestNeighborEdges(ids, vectors);
  store.saveMapEdges(edges);

  const groups = new Map<string, string[]>();
  clusterIds.forEach((cid, i) => {
    if (!groups.has(cid)) groups.set(cid, []);
    groups.get(cid)!.push(ids[i]);
  });
  // Singleton clusters ("a cluster of one idea") don't earn a constellation
  // name — they just sit as an unaffiliated star.
  const namedGroups = [...groups.entries()].filter(([, memberIds]) => memberIds.length >= 2);

  await nameConstellations(
    namedGroups.map(([cid, memberIds]) => ({
      clusterId: cid,
      starIds: memberIds,
      centroid: centroidOf(memberIds.map((id) => vectors[ids.indexOf(id)])),
    })),
  );

  return { stars: ids.length, clusters: namedGroups.length };
}

/** Places new scraps near their nearest neighbors without a full recompute, so a fresh star shows up immediately. */
export function placeNewScraps(): number {
  const missing = store.scrapsMissingLayout();
  if (missing.length === 0) return 0;

  const allEmbeddings = store.allEmbeddings();
  const embeddingById = new Map(allEmbeddings.map((e) => [e.scrapId, e.vector]));
  const existingLayout = store.getMapData().stars;
  const layoutById = new Map(existingLayout.map((s) => [s.scrapId, s]));

  const placements: { scrapId: string; x: number; y: number; z: number; clusterId: string | null }[] = [];

  for (const scrap of missing) {
    const vector = embeddingById.get(scrap.id);
    if (!vector) continue; // not embedded yet — placed on the next pass

    if (existingLayout.length === 0) {
      placements.push({ scrapId: scrap.id, x: 0, y: 0, z: 0, clusterId: null });
      continue;
    }

    // Nearest already-placed neighbor by cosine similarity; sit just beside it.
    let best: { id: string; score: number } | null = null;
    for (const [id, vec] of embeddingById) {
      if (id === scrap.id || !layoutById.has(id)) continue;
      const score = cosine(vector, vec);
      if (!best || score > best.score) best = { id, score };
    }

    if (best) {
      const anchor = layoutById.get(best.id)!;
      const jitter = () => (Math.random() - 0.5) * 0.6;
      placements.push({
        scrapId: scrap.id, x: anchor.x + jitter(), y: anchor.y + jitter(), z: anchor.z + jitter(),
        clusterId: anchor.clusterId,
      });
    } else {
      placements.push({ scrapId: scrap.id, x: (Math.random() - 0.5) * 4, y: (Math.random() - 0.5) * 4, z: (Math.random() - 0.5) * 4, clusterId: null });
    }
  }

  store.saveMapLayout(placements);
  return placements.length;
}

function layout3d(vectors: number[][]): [number, number, number][] {
  const n = vectors.length;
  if (n === 1) return [[0, 0, 0]];
  if (n <= 4) {
    // UMAP needs more neighbors than points to be meaningful; scatter small
    // sets on a small sphere instead of fighting the library's minimums.
    return vectors.map((_, i) => {
      const angle = (i / n) * Math.PI * 2;
      return [Math.cos(angle) * 2, Math.sin(angle) * 2, 0];
    });
  }
  const nNeighbors = Math.min(15, n - 1);
  const umap = new UMAP({ nComponents: 3, nNeighbors, minDist: 0.3, spread: 2 });
  const embedding = umap.fit(vectors);
  return fitToView(embedding.map((row) => [row[0], row[1], row[2]] as [number, number, number]));
}

/**
 * UMAP's output is neither centred nor a fixed size: depending on the data the
 * cloud can sit far from the origin, outside the camera's view. Centre it on
 * the origin and scale it so the farthest star sits at VIEW_RADIUS.
 */
const VIEW_RADIUS = 6;

export function fitToView(points: [number, number, number][]): [number, number, number][] {
  if (points.length === 0) return points;
  const mean = [0, 1, 2].map((d) => points.reduce((sum, p) => sum + p[d], 0) / points.length);
  const centred = points.map((p) => [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]] as [number, number, number]);
  const maxR = Math.max(...centred.map((p) => Math.hypot(p[0], p[1], p[2])));
  if (maxR === 0) return centred;
  const k = VIEW_RADIUS / maxR;
  return centred.map((p) => [p[0] * k, p[1] * k, p[2] * k] as [number, number, number]);
}

function clusterCount(n: number): number {
  return Math.max(2, Math.min(14, Math.round(Math.sqrt(n / 2))));
}

/** Plain k-means (euclidean, on the normalized embedding vectors) — no need for a full clustering library at this scale. */
function kmeans(vectors: number[][], k: number, iterations = 25): number[] {
  const n = vectors.length;
  if (n <= k) return vectors.map((_, i) => i);

  const dims = vectors[0].length;
  // k-means++-ish seeding: pick spread-out starting centroids rather than
  // random ones, which converges more reliably on skewed data.
  const centroids: number[][] = [vectors[Math.floor(Math.random() * n)]];
  while (centroids.length < k) {
    const distances = vectors.map((v) => Math.min(...centroids.map((c) => euclidean(v, c))));
    const total = distances.reduce((a, b) => a + b, 0) || 1;
    let r = Math.random() * total;
    let chosen = 0;
    for (let i = 0; i < n; i++) {
      r -= distances[i];
      if (r <= 0) { chosen = i; break; }
    }
    centroids.push(vectors[chosen]);
  }

  let assignments = new Array(n).fill(0);
  for (let iter = 0; iter < iterations; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const d = euclidean(vectors[i], centroids[c]);
        if (d < bestDist) { bestDist = d; best = c; }
      }
      if (assignments[i] !== best) { assignments[i] = best; changed = true; }
    }
    for (let c = 0; c < k; c++) {
      const members = vectors.filter((_, i) => assignments[i] === c);
      if (members.length === 0) continue;
      const centroid = new Array(dims).fill(0);
      for (const m of members) for (let d = 0; d < dims; d++) centroid[d] += m[d] / members.length;
      centroids[c] = centroid;
    }
    if (!changed) break;
  }
  return assignments;
}

function euclidean(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

function centroidOf(vectors: number[][]): [number, number, number] {
  // Only used as a rough tie-breaker for constellation naming order, not for
  // placement — so an average of the raw (pre-UMAP) vectors is fine.
  const dims = vectors[0]?.length ?? 0;
  const out = new Array(dims).fill(0);
  for (const v of vectors) for (let d = 0; d < dims; d++) out[d] += v[d] / vectors.length;
  return [out[0] ?? 0, out[1] ?? 0, out[2] ?? 0];
}

function nearestNeighborEdges(ids: string[], vectors: number[][]): MapEdge[] {
  const f32 = vectors.map((v) => Float32Array.from(v));
  const edges = new Map<string, MapEdge>();
  for (let i = 0; i < ids.length; i++) {
    const scored = ids
      .map((id, j) => (i === j ? null : { id, score: cosine(f32[i], f32[j]) }))
      .filter((s): s is { id: string; score: number } => s !== null && s.score >= SIMILARITY_THRESHOLD)
      .sort((a, b) => b.score - a.score)
      .slice(0, NEIGHBORS_PER_STAR);
    for (const s of scored) {
      const key = [ids[i], s.id].sort().join('|');
      if (!edges.has(key)) edges.set(key, { a: ids[i], b: s.id, weight: s.score });
    }
  }
  return [...edges.values()];
}
