import type {
  ExtractEvent, Lens, MapData, Pocket, RunSummary, Scrap, SortEvent,
} from '../../shared/types.ts';

/** The only fetch layer — every component goes through here. */

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error ?? `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

/* Pockets */

export function listPockets(): Promise<Pocket[]> {
  return fetch('/api/pockets').then((r) => json(r));
}

export function createPocket(input: { name: string; description?: string | null }): Promise<Pocket> {
  return fetch('/api/pockets', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }).then((r) => json(r));
}

export function updatePocket(id: string, patch: Partial<Pick<Pocket, 'name' | 'description' | 'hue' | 'sortOrder'>>): Promise<Pocket> {
  return fetch(`/api/pockets/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }).then((r) => json(r));
}

export function archivePocket(id: string): Promise<{ ok: true }> {
  return fetch(`/api/pockets/${id}/archive`, { method: 'POST' }).then((r) => json(r));
}

export function suggestedLenses(pocketId: string, refresh = false): Promise<Lens[]> {
  return fetch(`/api/pockets/${pocketId}/suggested-lenses${refresh ? '?refresh=true' : ''}`).then((r) => json(r));
}

/* Scraps */

export interface ListScrapsResult { scraps: Scrap[]; total: number }

export function listScraps(params: {
  pocketId?: string | null; q?: string; kind?: string; order?: 'newest' | 'oldest'; limit?: number; offset?: number;
}): Promise<ListScrapsResult> {
  const qs = new URLSearchParams();
  if (params.pocketId !== undefined) qs.set('pocketId', params.pocketId === null ? 'null' : params.pocketId);
  if (params.q) qs.set('q', params.q);
  if (params.kind) qs.set('kind', params.kind);
  if (params.order) qs.set('order', params.order);
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.offset) qs.set('offset', String(params.offset));
  return fetch(`/api/scraps?${qs}`).then((r) => json(r));
}

export function getScrap(id: string): Promise<Scrap> {
  return fetch(`/api/scraps/${id}`).then((r) => json(r));
}

export interface ListItemInput { name: string; detail: string | null; tags: string[]; date: string | null }

export function updateScrap(id: string, patch: {
  pocketId?: string | null; title?: string | null; body?: string; note?: string | null; items?: ListItemInput[];
}): Promise<Scrap> {
  return fetch(`/api/scraps/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }).then((r) => json(r));
}

export function deleteScrap(id: string): Promise<{ ok: true }> {
  return fetch(`/api/scraps/${id}`, { method: 'DELETE' }).then((r) => json(r));
}

/** Folds a scrap into its suggested running list (see store.mergeScrapItems) — returns the updated target. */
export function mergeScrap(id: string): Promise<Scrap> {
  return fetch(`/api/scraps/${id}/merge`, { method: 'POST' }).then((r) => json(r));
}

export function dismissMergeSuggestion(id: string): Promise<{ ok: true }> {
  return fetch(`/api/scraps/${id}/dismiss-merge`, { method: 'POST' }).then((r) => json(r));
}

/** Appends one new row to an existing list — used when a short paste turns out to belong on it. */
export function appendItemToScrap(scrapId: string, item: ListItemInput): Promise<Scrap> {
  return fetch(`/api/scraps/${scrapId}/items`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item),
  }).then((r) => json(r));
}

/**
 * Checked before capture for a short paste — "does this belong on an
 * existing running list". No side effects; the caller decides what to do
 * with the answer. Null means no match (or nothing to check against).
 */
export function checkListMatch(text: string, pocketId: string | null): Promise<{ scrapId: string; title: string } | null> {
  return fetch('/api/capture/list-match', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, pocketId }),
  }).then((r) => json(r));
}

export function touchScraps(ids: string[]): Promise<{ ok: true }> {
  return fetch('/api/scraps/touch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
  }).then((r) => json(r));
}

export function captureText(input: { pocketId: string | null; text: string; note?: string | null; title?: string | null }): Promise<Scrap> {
  const form = new FormData();
  if (input.pocketId) form.set('pocketId', input.pocketId);
  form.set('text', input.text);
  if (input.note) form.set('note', input.note);
  if (input.title) form.set('title', input.title);
  return fetch('/api/capture', { method: 'POST', body: form }).then((r) => json(r));
}

export function captureFile(input: { pocketId: string | null; file: File; note?: string | null; title?: string | null }): Promise<Scrap> {
  const form = new FormData();
  if (input.pocketId) form.set('pocketId', input.pocketId);
  form.set('file', input.file);
  if (input.note) form.set('note', input.note);
  if (input.title) form.set('title', input.title);
  return fetch('/api/capture', { method: 'POST', body: form }).then((r) => json(r));
}

/* Lenses */

export function listLenses(pocketId: string | null, kind?: string): Promise<Lens[]> {
  const qs = new URLSearchParams();
  qs.set('pocketId', pocketId === null ? 'null' : pocketId);
  if (kind) qs.set('kind', kind);
  return fetch(`/api/lenses?${qs}`).then((r) => json(r));
}

export function getLens(id: string): Promise<{ lens: Lens; scraps: Scrap[] }> {
  return fetch(`/api/lenses/${id}`).then((r) => json(r));
}

export function saveLens(id: string): Promise<Lens> {
  return fetch(`/api/lenses/${id}/save`, { method: 'POST' }).then((r) => json(r));
}

export function deleteLens(id: string): Promise<{ ok: true }> {
  return fetch(`/api/lenses/${id}`, { method: 'DELETE' }).then((r) => json(r));
}

/** SSE reader shared by every streamed AI call — parses `data: {...}` frames as they arrive. */
async function streamEvents<T>(
  url: string,
  body: unknown,
  onEvent: (event: T) => void,
  signal: AbortSignal | undefined,
  startFailedMessage: string,
): Promise<void> {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (!res.ok || !res.body) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    onEvent({ type: 'error', error: errBody.error ?? startFailedMessage } as T);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      try {
        onEvent(JSON.parse(line.slice(6)) as T);
      } catch {
        // ignore malformed chunk
      }
    }
  }
}

/**
 * Streams a "Sort your pocket" run over SSE. Calls `onEvent` for each parsed
 * event as it arrives; resolves once the stream ends.
 */
export function runSort(
  input: { prompt: string; pocketId: string | null; allowApiFallback?: boolean },
  onEvent: (event: SortEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamEvents('/api/sort', input, onEvent, signal, 'The sort failed to start.');
}

/**
 * Streams an "extract key info" run over SSE. Ends with a `scraps` event
 * carrying whatever got saved (one general scrap, or one per opportunity
 * found), then `done`.
 */
export function runExtract(
  input: { text: string; pocketId: string | null; note?: string | null; allowApiFallback?: boolean },
  onEvent: (event: ExtractEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamEvents('/api/extract', input, onEvent, signal, 'The extraction failed to start.');
}

/* Map */

export function getMap(pocketId?: string | null): Promise<MapData> {
  const qs = pocketId ? `?pocketId=${pocketId}` : '';
  return fetch(`/api/map${qs}`).then((r) => json(r));
}

export function recomputeMap(): Promise<{ stars: number; clusters: number }> {
  return fetch('/api/map/recompute', { method: 'POST' }).then((r) => json(r));
}

/* Runs / health */

export function getRunSummary(): Promise<RunSummary> {
  return fetch('/api/runs').then((r) => json(r));
}

export function getHealth(): Promise<{ ok: boolean; scrapCount: number; apiFallbackAvailable: boolean }> {
  return fetch('/api/health').then((r) => json(r));
}

export function enrichNow(): Promise<{ processed: number; failed: number }> {
  return fetch('/api/enrich/run-now', { method: 'POST' }).then((r) => json(r));
}
