import * as store from '../store.ts';
import { runAgentOnce } from './runtime.ts';
import { extractJson, POCKET_VOICE } from './prompts.ts';

const NAMING_MODEL = 'claude-haiku-4-5';

interface ClusterInput {
  clusterId: string;
  starIds: string[];
  centroid: [number, number, number];
}

interface NamedCluster {
  clusterId: string;
  name: string;
  blurb: string;
}

/**
 * Names each cluster the layout pass found, in one call rather than one per
 * cluster — there might be a dozen of them, and their names only need to be
 * good, not deeply reasoned about individually.
 */
export async function nameConstellations(clusters: ClusterInput[]): Promise<void> {
  if (clusters.length === 0) {
    store.saveConstellations([]);
    return;
  }

  const described = clusters.map((c) => {
    const scraps = store.getScraps(c.starIds.slice(0, 12));
    const tagCounts = new Map<string, number>();
    for (const s of scraps) for (const t of s.enrichment?.tags ?? []) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
    const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([t]) => t);
    const summaries = scraps.map((s) => s.enrichment?.summary ?? s.title ?? s.body.slice(0, 80)).filter(Boolean);
    return { clusterId: c.clusterId, topTags, summaries: summaries.slice(0, 8) };
  });

  const prompt = `Here are clusters of related scraps from a personal idea-repository, found by embedding similarity. Give each one an evocative constellation name (2-4 words, like a real constellation name — "The Cartographer's Daughter", "Machines That Think") and a one-sentence blurb describing what actually connects the scraps in it.

${described.map((c, i) => `Cluster ${i} (id: ${c.clusterId}):\nTags: ${c.topTags.join(', ') || '(none)'}\nScraps:\n${c.summaries.map((s) => `- ${s}`).join('\n')}`).join('\n\n')}

Return strict JSON only: {"clusters": [{"clusterId": "...", "name": "...", "blurb": "..."}]}`;

  const { text, ok } = await runAgentOnce({
    purpose: 'constellation',
    model: NAMING_MODEL,
    systemPrompt: POCKET_VOICE,
    prompt,
    maxTurns: 1,
  });

  const parsed = ok ? extractJson<{ clusters: NamedCluster[] }>(text) : null;
  const named = new Map((parsed?.clusters ?? []).map((c) => [c.clusterId, c]));

  const clustersById = new Map(clusters.map((c) => [c.clusterId, c]));
  store.saveConstellations(
    clusters.map((c) => {
      const n = named.get(c.clusterId);
      return {
        name: n?.name ?? 'Unnamed Cluster',
        blurb: n?.blurb ?? null,
        starIds: clustersById.get(c.clusterId)!.starIds,
        centroid: c.centroid,
      };
    }),
  );
}
