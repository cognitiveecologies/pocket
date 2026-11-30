import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Pocket, Scrap } from '../../shared/types.ts';
import { deleteScrap, dismissMergeSuggestion, mergeScrap, updateScrap } from '../lib/api.ts';
import { useQueryClient } from '@tanstack/react-query';
import { Markdown } from './Markdown.tsx';

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

export function ScrapCard({ scrap, pockets }: { scrap: Scrap; pockets: Pocket[] }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(scrap.body);
  const [showOriginal, setShowOriginal] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  // The right-click menu closes on any click elsewhere, Escape, scroll or resize.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['scraps'] });

  async function saveEdit() {
    setEditing(false);
    if (body !== scrap.body) {
      await updateScrap(scrap.id, { body });
      invalidate();
    }
  }

  async function moveTo(pocketId: string) {
    await updateScrap(scrap.id, { pocketId });
    invalidate();
    qc.invalidateQueries({ queryKey: ['pockets'] });
  }

  async function remove() {
    await deleteScrap(scrap.id);
    invalidate();
    qc.invalidateQueries({ queryKey: ['pockets'] });
  }

  /** Removing a wrong row is just "save the item list minus this one" — there's no independent value in a single-item endpoint at this scale. */
  async function removeItem(itemId: string) {
    const remaining = scrap.items
      .filter((i) => i.id !== itemId)
      .map((i) => ({ name: i.name, detail: i.detail, tags: i.tags, date: i.date }));
    await updateScrap(scrap.id, { items: remaining });
    invalidate();
  }

  async function acceptMerge() {
    await mergeScrap(scrap.id);
    invalidate();
  }

  async function dismissMerge() {
    await dismissMergeSuggestion(scrap.id);
    invalidate();
  }

  const otherPockets = pockets.filter((p) => p.id !== scrap.pocketId);
  const heading = scrap.title || kindLabel(scrap);
  const hasHead = !!heading || scrap.items.length > 0;

  return (
    <div
      className="scrap-card"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        // Clamp so the menu never spills off the right/bottom edge.
        const x = Math.min(e.clientX, window.innerWidth - 200);
        const y = Math.min(e.clientY, window.innerHeight - (140 + otherPockets.length * 28));
        setMenu({ x, y: Math.max(8, y) });
      }}
    >
      {hasHead && (
        // Untitled, item-less scraps skip this row entirely rather than
        // leaving a blank line with just the timestamp dangling on it — the
        // timestamp moves down to a trailing line under the body instead.
        <div className="scrap-head">
          <span className="scrap-title">
            {heading}
            {scrap.items.length > 0 && <span className="scrap-item-count">{scrap.items.length} items</span>}
          </span>
          <span className="scrap-meta">{timeAgo(scrap.createdAt)}</span>
        </div>
      )}

      {scrap.kind === 'image' && scrap.filePath && (
        <img className="scrap-image" src={`/${scrap.filePath}`} alt={scrap.title ?? 'pasted image'} />
      )}

      {scrap.kind === 'link' && scrap.sourceUrl && (
        <div style={{ marginBottom: 6 }}>
          <a href={scrap.sourceUrl} target="_blank" rel="noreferrer">{scrap.sourceUrl}</a>
        </div>
      )}

      {editing ? (
        <textarea
          className="scrap-body"
          data-editing="true"
          value={body}
          autoFocus
          onChange={(e) => setBody(e.target.value)}
          onBlur={() => void saveEdit()}
        />
      ) : (
        <div className="scrap-body" onDoubleClick={() => setEditing(true)}>
          {showOriginal ? (
            scrap.rawBody || <span style={{ opacity: 0.5 }}>(no text yet — still fetching)</span>
          ) : scrap.body ? (
            // A scrap with a rawBody went through "extract key info" — its body
            // is the short context blurb Claude wrote alongside the list (or
            // the whole condensed answer, if there was no list). The items
            // themselves render below as their own rows, not as markdown text,
            // so each can carry its own remove button. A plain pasted scrap
            // (no rawBody) keeps rendering as literal text, pre-wrap included,
            // since a stray "*" there is just a stray "*".
            scrap.rawBody ? <Markdown text={scrap.body} /> : scrap.body
          ) : scrap.items.length === 0 ? (
            <span style={{ opacity: 0.5 }}>(no text yet — still fetching)</span>
          ) : null}
        </div>
      )}

      {!editing && !showOriginal && scrap.items.length > 0 && (
        <div className="item-list">
          {scrap.items.map((item) => (
            <div className="item-row" key={item.id}>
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
              <button className="item-remove" title="Remove this item" onClick={() => void removeItem(item.id)}>×</button>
            </div>
          ))}
        </div>
      )}

      {scrap.rawBody && scrap.rawBody !== scrap.body && (
        <button
          onClick={() => setShowOriginal((s) => !s)}
          style={{ background: 'none', border: 'none', color: 'var(--text-faint)', fontSize: 11.5, padding: 0, marginTop: 4 }}
        >
          {showOriginal ? '← back to extracted key info' : 'show original paste'}
        </button>
      )}

      {!hasHead && <div className="scrap-meta scrap-meta-trailing">{timeAgo(scrap.createdAt)}</div>}

      {scrap.note && <div className="scrap-meta" style={{ marginTop: 6 }}>Note: {scrap.note}</div>}

      {scrap.processedAt && (
        <div className="scrap-meta" style={{ marginTop: 6, opacity: 0.7 }}>
          ✓ adopted in {scrap.processedBy}
        </div>
      )}

      {scrap.suggestedMergeScrapId && scrap.suggestedMergeTitle && (
        <div className="suggested-move">
          Claude thinks this continues "{scrap.suggestedMergeTitle}" —{' '}
          <button onClick={() => void acceptMerge()}>merge</button>{' '}
          <button onClick={() => void dismissMerge()}>not now</button>
        </div>
      )}

      {menu && createPortal(
        <div className="context-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
          <button onClick={() => { setMenu(null); setEditing(true); }}>Edit</button>
          {otherPockets.length > 0 && (
            <>
              <div className="context-menu-label">Move to</div>
              {otherPockets.map((p) => (
                <button key={p.id} className="context-menu-sub" onClick={() => { setMenu(null); void moveTo(p.id); }}>{p.name}</button>
              ))}
            </>
          )}
          <div className="context-menu-sep" />
          <button className="danger" onClick={() => { setMenu(null); void remove(); }}>Delete</button>
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Fallback heading for an untitled scrap — plain text has none, on purpose: no title means no title. */
function kindLabel(scrap: Scrap): string {
  if (scrap.kind === 'image') return 'Image';
  if (scrap.kind === 'file') return 'File';
  if (scrap.kind === 'link') return 'Link';
  return '';
}
