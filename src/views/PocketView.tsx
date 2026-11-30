import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Lens, Scrap } from '../../shared/types.ts';
import { usePockets } from '../lib/hooks.ts';
import { getLens, getScrap } from '../lib/api.ts';
import { PocketTabs } from '../components/PocketTabs.tsx';
import { SortBar } from '../components/SortBar.tsx';
import { AddToPocket } from '../components/AddToPocket.tsx';
import { DocumentView } from './DocumentView.tsx';
import { LensView } from './LensView.tsx';
import { ConstellationView } from './ConstellationView.tsx';

type ViewMode = 'document' | 'lens' | 'constellation';

export function PocketView() {
  const { data: pockets = [] } = usePockets();
  const [pocketId, setPocketId] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>('document');
  const [activeLens, setActiveLens] = useState<Lens | null>(null);
  const [activeLensScraps, setActiveLensScraps] = useState<Scrap[]>([]);

  const [addOpen, setAddOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingText, setPendingText] = useState<string>('');

  // A paste anywhere on the page — while nothing else is capturing focus —
  // opens Add to pocket pre-filled, so getting something in is one keystroke.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return;
      const file = e.clipboardData?.files?.[0];
      const text = e.clipboardData?.getData('text');
      if (file) { setPendingFile(file); setPendingText(''); setAddOpen(true); }
      else if (text) { setPendingText(text); setPendingFile(null); setAddOpen(true); }
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  async function openLens(lens: Lens) {
    if (lens.id.startsWith('constellation:') || lens.id === 'local') {
      // Synthetic lens (from the constellation view or a single focused
      // scrap) — the groups already carry everything; just fetch the scraps.
      // An itemRef's own parent scrap has to come along too, since the item
      // itself is read live off the fetched scrap's `.items`.
      const ids = lens.groups.flatMap((g) => [...g.scrapIds, ...g.itemRefs.map((r) => r.scrapId)]);
      const scraps = await Promise.all(ids.map((id) => getScrap(id).catch(() => null)));
      setActiveLensScraps(scraps.filter((s): s is Scrap => !!s));
      setActiveLens(lens);
      setView('lens');
      return;
    }
    const full = await getLens(lens.id);
    setActiveLens(full.lens);
    setActiveLensScraps(full.scraps);
    setView('lens');
  }

  async function openScrapAsLens(scrapId: string) {
    const scrap = await getScrap(scrapId);
    const nowIso = new Date().toISOString();
    setActiveLens({
      id: 'local', pocketId, prompt: '', title: scrap.title ?? 'Scrap', kind: 'adhoc',
      groups: [{ heading: scrap.title ?? 'Scrap', note: null, scrapIds: [scrap.id], itemRefs: [] }],
      createdAt: nowIso, refreshedAt: nowIso,
    });
    setActiveLensScraps([scrap]);
    setView('lens');
  }

  return (
    <div className="app-shell">
      <div className="top-bar">
        <div className="brand">✨ Pocket</div>
        <PocketTabs pockets={pockets} currentPocketId={pocketId} onSelect={(id) => { setPocketId(id); setView('document'); }} />
        <div className="view-switch">
          <button data-active={view === 'document'} onClick={() => setView('document')}>Document</button>
          <button data-active={view === 'lens'} disabled={!activeLens} onClick={() => activeLens && setView('lens')}>Lens</button>
          <button data-active={view === 'constellation'} onClick={() => setView('constellation')}>Constellation</button>
        </div>
        <Link to="/settings" className="btn" style={{ marginLeft: 8, fontSize: 12 }}>Settings</Link>
      </div>

      <SortBar pocketId={pocketId} onLens={(lens) => void openLens(lens)} />

      <div className="main-content">
        {view === 'document' && <DocumentView pocketId={pocketId} pockets={pockets} />}
        {view === 'lens' && activeLens && (
          <LensView lens={activeLens} scraps={activeLensScraps} pockets={pockets} onClose={() => setView('document')} />
        )}
        {view === 'constellation' && (
          <ConstellationView
            pocketId={pocketId}
            pockets={pockets}
            onOpenScrap={(id) => void openScrapAsLens(id)}
            onOpenConstellation={(lens) => void openLens(lens)}
          />
        )}
      </div>

      <button className="fab" title="Add to pocket" onClick={() => { setPendingFile(null); setPendingText(''); setAddOpen(true); }}>+</button>

      <AddToPocket
        open={addOpen}
        onClose={() => setAddOpen(false)}
        pockets={pockets}
        defaultPocketId={pocketId}
        initialText={pendingText}
        initialFile={pendingFile}
      />
    </div>
  );
}
