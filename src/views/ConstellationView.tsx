import { Suspense, useMemo, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import { useQueryClient } from '@tanstack/react-query';
import type { Constellation, Lens, MapStar, Pocket } from '../../shared/types.ts';
import { recomputeMap } from '../lib/api.ts';
import { useMapData } from '../lib/hooks.ts';
import { Markdown } from '../components/Markdown.tsx';

function StarMesh({
  star, pocket, onOpen,
}: {
  star: MapStar;
  pocket: Pocket | undefined;
  onOpen: (scrapId: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const color = pocket ? `hsl(${pocket.hue}, 70%, 68%)` : '#f4d06f';
  const isRecent = Date.now() - new Date(star.createdAt).getTime() < 1000 * 60 * 60 * 24 * 3;
  const size = isRecent ? 0.15 : 0.1;

  return (
    <group position={[star.x, star.y, star.z]}>
      <mesh
        onPointerOver={(e) => { e.stopPropagation(); setHovered(true); document.body.style.cursor = 'pointer'; }}
        onPointerOut={() => { setHovered(false); document.body.style.cursor = 'auto'; }}
        onClick={(e) => { e.stopPropagation(); onOpen(star.scrapId); }}
      >
        <sphereGeometry args={[size, 12, 12]} />
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
      {hovered && (
        <Html distanceFactor={12} style={{ pointerEvents: 'none' }} zIndexRange={[10, 0]}>
          <div className="star-tooltip">
            <strong>{star.title || '(untitled)'}</strong>
            {star.summary && <Markdown text={star.summary} />}
          </div>
        </Html>
      )}
    </group>
  );
}

export function ConstellationView({
  pocketId, pockets, onOpenScrap, onOpenConstellation,
}: {
  pocketId: string | null;
  pockets: Pocket[];
  onOpenScrap: (scrapId: string) => void;
  onOpenConstellation: (lens: Lens) => void;
}) {
  const { data, isLoading } = useMapData(pocketId);
  const qc = useQueryClient();
  const [recomputing, setRecomputing] = useState(false);
  const pocketById = useMemo(() => new Map(pockets.map((p) => [p.id, p])), [pockets]);
  const starById = useMemo(() => new Map((data?.stars ?? []).map((s) => [s.scrapId, s])), [data]);

  async function recompute() {
    setRecomputing(true);
    try {
      await recomputeMap();
      await qc.invalidateQueries({ queryKey: ['map'] });
    } finally {
      setRecomputing(false);
    }
  }

  function openConstellation(c: Constellation) {
    const nowIso = new Date().toISOString();
    onOpenConstellation({
      id: `constellation:${c.id}`,
      pocketId,
      prompt: c.blurb ?? '',
      title: c.name,
      kind: 'adhoc',
      groups: [{ heading: c.name, note: c.blurb, scrapIds: c.starIds, itemRefs: [] }],
      createdAt: nowIso,
      refreshedAt: nowIso,
    });
  }

  if (isLoading) return <div className="empty-state">Charting the sky…</div>;

  if (!data || data.stars.length === 0) {
    return (
      <div className="empty-state">
        No stars yet — the map fills in once a few scraps have been tagged.
        <div style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={recomputing} onClick={() => void recompute()}>
            {recomputing ? 'Charting…' : 'Chart the sky now'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="constellation-view">
      <div className="constellation-overlay">
        <span className="badge">
          {data.stars.length} stars · {data.constellations.length} constellations{data.stale ? ' · new scraps not yet placed' : ''}
        </span>
        <button className="btn" disabled={recomputing} onClick={() => void recompute()}>
          {recomputing ? 'Charting…' : 'Recompute'}
        </button>
      </div>

      {data.constellations.length > 0 && (
        <div className="constellation-overlay" style={{ top: 'auto', bottom: 12 }}>
          <div className="chip-row">
            {data.constellations.map((c) => (
              <button key={c.id} className="chip" onClick={() => openConstellation(c)}>{c.name}</button>
            ))}
          </div>
          <span />
        </div>
      )}

      <Canvas camera={{ position: [0, 0, 14], fov: 55 }}>
        <ambientLight intensity={0.7} />
        <Suspense fallback={null}>
          {data.edges.map((e, i) => {
            const a = starById.get(e.a);
            const b = starById.get(e.b);
            if (!a || !b) return null;
            return (
              <Line
                key={i}
                points={[[a.x, a.y, a.z], [b.x, b.y, b.z]]}
                color="#3a3f6a"
                lineWidth={1}
                transparent
                opacity={0.2 + e.weight * 0.35}
              />
            );
          })}
          {data.stars.map((s) => (
            <StarMesh
              key={s.scrapId}
              star={s}
              pocket={s.pocketId ? pocketById.get(s.pocketId) : undefined}
              onOpen={onOpenScrap}
            />
          ))}
        </Suspense>
        <OrbitControls enableDamping autoRotate autoRotateSpeed={0.2} />
      </Canvas>
    </div>
  );
}
