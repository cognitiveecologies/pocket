import type { Lens, Pocket, Scrap } from '../../shared/types.ts';
import { saveLens } from '../lib/api.ts';
import { ScrapCard } from '../components/ScrapCard.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { useQueryClient } from '@tanstack/react-query';

export function LensView({
  lens, scraps, pockets, onClose,
}: {
  lens: Lens;
  scraps: Scrap[];
  pockets: Pocket[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const scrapsById = new Map(scraps.map((s) => [s.id, s]));

  async function pin() {
    await saveLens(lens.id);
    qc.invalidateQueries({ queryKey: ['saved-lenses'] });
  }

  return (
    <div className="doc-scroll">
      <div className="lens-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <div className="lens-title">{lens.title || 'Sorted'}</div>
          <div className="lens-prompt">“{lens.prompt}”</div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {lens.kind !== 'saved' && <button className="btn" onClick={() => void pin()}>Pin this sort</button>}
          <button className="btn" onClick={onClose}>Back to document</button>
        </div>
      </div>

      {lens.groups.map((group, i) => (
        <div className="lens-group" key={i}>
          <div className="lens-group-heading">{group.heading}</div>
          {group.note && <Markdown text={group.note} className="lens-group-note" />}
          {group.scrapIds.map((id) => {
            const scrap = scrapsById.get(id);
            return scrap ? <ScrapCard key={id} scrap={scrap} pockets={pockets} /> : null;
          })}
          {group.itemRefs.map((ref) => {
            // A search_items match shown as itself — the row, not the whole
            // running list it lives in, since that's exactly the point of
            // asking for "good coastal routes" rather than a whole note.
            const scrap = scrapsById.get(ref.scrapId);
            const item = scrap?.items.find((it) => it.id === ref.itemId);
            if (!scrap || !item) return null;
            return (
              <div className="lens-item-card" key={ref.itemId}>
                <div className="item-row-main">
                  <span className="item-name">{item.name}</span>
                  {item.detail && <span className="item-detail"> — {item.detail}</span>}
                  {item.date && <span className="item-date">{item.date}</span>}
                  {item.tags.length > 0 && (
                    <span className="item-tags">
                      {item.tags.map((t) => <span className="item-tag" key={t}>{t}</span>)}
                    </span>
                  )}
                </div>
                <div className="lens-item-source">from "{scrap.title ?? 'Untitled'}"</div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
