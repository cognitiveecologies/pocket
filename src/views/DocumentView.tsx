import { useMemo, useState } from 'react';
import type { Pocket } from '../../shared/types.ts';
import { useScraps } from '../lib/hooks.ts';
import { ScrapCard } from '../components/ScrapCard.tsx';

export function DocumentView({ pocketId, pockets }: { pocketId: string | null; pockets: Pocket[] }) {
  const [q, setQ] = useState('');
  const [order, setOrder] = useState<'newest' | 'oldest'>('newest');
  const { data, isLoading } = useScraps({ pocketId, q: q || undefined, order, limit: 200 });
  const scraps = useMemo(() => data?.scraps ?? [], [data]);

  return (
    <>
      <div className="doc-toolbar">
        <input
          type="search"
          placeholder="Search this pocket…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select value={order} onChange={(e) => setOrder(e.target.value as 'newest' | 'oldest')} style={{ padding: '8px 10px' }}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>
      </div>

      {/*
       * Plainly rendered, not virtualized — the API hard-caps this list at
       * 200 scraps (server/routes/scraps.ts), and 200 cards is nothing for a
       * browser to lay out normally. This used to go through
       * @tanstack/react-virtual, which reserves real value for lists too
       * long to ever fully render, but bought nothing here at this size and
       * cost real correctness: its measured-row-height cache is keyed by
       * position, so switching pockets, flipping newest/oldest, or search —
       * anything that puts a different scrap at the same index — could
       * position a row using a stale neighbor's height until it
       * individually remeasured, which showed up as uneven gaps between
       * notes right after a switch. A plain map() has no such cache to go
       * stale, so that whole failure mode is gone rather than patched.
       */}
      <div className="doc-scroll">
        {isLoading ? (
          <div className="empty-state">Loading…</div>
        ) : scraps.length === 0 ? (
          <div className="empty-state">
            {q ? 'Nothing matches that search.' : 'Nothing here yet — add your first scrap.'}
          </div>
        ) : (
          scraps.map((scrap) => <ScrapCard key={scrap.id} scrap={scrap} pockets={pockets} />)
        )}
      </div>
    </>
  );
}
