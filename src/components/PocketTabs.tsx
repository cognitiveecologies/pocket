import { useState } from 'react';
import type { Pocket } from '../../shared/types.ts';
import { useCreatePocket } from '../lib/hooks.ts';

export function PocketTabs({
  pockets, currentPocketId, onSelect,
}: {
  pockets: Pocket[];
  currentPocketId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const createPocket = useCreatePocket();

  async function submit() {
    if (!name.trim()) { setAdding(false); return; }
    const pocket = await createPocket.mutateAsync({ name: name.trim() });
    setName('');
    setAdding(false);
    onSelect(pocket.id);
  }

  return (
    <div className="pocket-tabs">
      <button
        className="pocket-tab"
        data-active={currentPocketId === null}
        onClick={() => onSelect(null)}
      >
        All pockets
      </button>
      {pockets.map((p) => (
        <button
          key={p.id}
          className="pocket-tab"
          data-active={currentPocketId === p.id}
          style={{ '--tab-color': `hsl(${p.hue}, 55%, ${currentPocketId === p.id ? '22%' : '14%'})` } as React.CSSProperties}
          onClick={() => onSelect(p.id)}
        >
          {p.name}
          <span className="count">{p.scrapCount}</span>
        </button>
      ))}
      {adding ? (
        <input
          autoFocus
          style={{ width: 120, padding: '6px 10px', borderRadius: 999, fontSize: 13 }}
          value={name}
          placeholder="Pocket name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); if (e.key === 'Escape') setAdding(false); }}
          onBlur={() => void submit()}
        />
      ) : (
        <button className="pocket-tab add-pocket" onClick={() => setAdding(true)}>+ pocket</button>
      )}
    </div>
  );
}
