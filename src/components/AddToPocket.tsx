import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Pocket } from '../../shared/types.ts';
import { appendItemToScrap, captureFile, captureText, checkListMatch, runExtract } from '../lib/api.ts';

/** "Just a name" — short enough that it might be one more row for an existing list rather than a note of its own. */
function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

export function AddToPocket({
  open, onClose, pockets, defaultPocketId, initialText, initialFile,
}: {
  open: boolean;
  onClose: () => void;
  pockets: Pocket[];
  defaultPocketId: string | null;
  initialText?: string;
  initialFile?: File | null;
}) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [pocketId, setPocketId] = useState<string | null>(defaultPocketId);
  const [dragActive, setDragActive] = useState(false);
  const [saving, setSaving] = useState(false);
  const [extractMode, setExtractMode] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [listMatch, setListMatch] = useState<{ scrapId: string; title: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTitle('');
      setText(initialText ?? '');
      setFile(initialFile ?? null);
      setPocketId(defaultPocketId);
      setExtractMode(false);
      setStatus('');
      setError('');
      setListMatch(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const noteTitle = title.trim() || null;
  // A short paste might be one more row for a running list — but not when
  // the user gave it a title, which makes it a note of its own.
  const isShort = !file && !noteTitle && text.trim().length > 0 && wordCount(text) <= 20;

  async function submit() {
    if (!text.trim() && !file) return;
    setSaving(true);
    setError('');
    try {
      if (extractMode && !file) {
        await doExtract();
      } else if (file) {
        await captureFile({ pocketId, file, title: noteTitle });
        finishUp();
      } else if (isShort) {
        // A bare name ("Museum of Small Boats") is often one more row for
        // a running list already in the pocket, not a note of its own —
        // check before saving, so the choice is made once, not fixed after
        // the fact.
        setStatus('Checking for a matching list…');
        const match = await checkListMatch(text.trim(), pocketId).catch(() => null);
        setStatus('');
        if (match) {
          setListMatch(match);
          return; // Waits on addToMatchedList / keepStandalone / cancelMatch below.
        }
        await captureText({ pocketId, text: text.trim(), title: noteTitle });
        finishUp();
      } else {
        await captureText({ pocketId, text: text.trim(), title: noteTitle });
        finishUp();
      }
    } finally {
      setSaving(false);
    }
  }

  async function addToMatchedList() {
    if (!listMatch) return;
    setSaving(true);
    try {
      await appendItemToScrap(listMatch.scrapId, { name: text.trim(), detail: null, tags: [], date: null });
      finishUp();
    } finally {
      setSaving(false);
    }
  }

  async function keepStandalone() {
    setSaving(true);
    try {
      await captureText({ pocketId, text: text.trim(), title: noteTitle });
      finishUp();
    } finally {
      setSaving(false);
    }
  }

  async function doExtract() {
    setStatus('Reading it over…');
    let sawScraps = false;
    let hadError = false;
    await runExtract({ pocketId, text: text.trim() }, (event) => {
      if (event.type === 'text' && event.text) setStatus(event.text);
      if (event.type === 'scraps') {
        sawScraps = true;
        finishUp();
      }
      if (event.type === 'error') {
        hadError = true;
        setError(event.error ?? 'Something went wrong.');
      }
    });
    if (!sawScraps && !hadError) setStatus('');
  }

  function finishUp() {
    qc.invalidateQueries({ queryKey: ['scraps'] });
    qc.invalidateQueries({ queryKey: ['pockets'] });
    onClose();
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
    const dropped = e.dataTransfer.files[0];
    if (dropped) { setFile(dropped); setExtractMode(false); }
  }

  const canExtract = !file && text.trim().length > 200;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Add to pocket</h2>

        {file ? (
          <div className="drop-zone" data-active="true">
            {file.name} <button className="btn" style={{ marginLeft: 8 }} onClick={() => setFile(null)}>remove</button>
          </div>
        ) : (
          <>
            {!extractMode && (
              <input
                className="modal-title-input"
                placeholder="Title (optional)"
                value={title}
                disabled={saving}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
            <textarea
              autoFocus
              placeholder="Paste a thought, a link, a paragraph — anything."
              value={text}
              disabled={saving}
              onChange={(e) => { setText(e.target.value); setListMatch(null); }}
            />
            <div
              className="drop-zone"
              data-active={dragActive}
              onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
              onDragLeave={() => setDragActive(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
            >
              or drop an image / PDF / docx here — click to browse
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.pdf,.docx"
              style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setExtractMode(false); } }}
            />
          </>
        )}

        {canExtract && (
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 10, fontSize: 12.5, color: 'var(--text-dim)' }}>
            <input type="checkbox" checked={extractMode} disabled={saving} onChange={(e) => setExtractMode(e.target.checked)} style={{ marginTop: 2 }} />
            <span>
              Extract key info only — good for a long AI message. Condenses it into one clearly
              titled note (and, if it's a list of things like trains or museums, keeps each
              one individually searchable) instead of saving it word for word. The original stays
              attached.
            </span>
          </label>
        )}

        <div className="modal-row">
          <select
            value={pocketId ?? ''}
            disabled={saving}
            onChange={(e) => { setPocketId(e.target.value || null); setListMatch(null); }}
          >
            <option value="">Unfiled (Claude will suggest)</option>
            {pockets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>

        {status && <div className="sort-status" style={{ marginTop: 10 }}>{status}</div>}
        {error && <div className="sort-status" style={{ marginTop: 10, color: 'var(--danger)' }}>{error}</div>}

        {listMatch ? (
          <>
            <div className="sort-status" style={{ marginTop: 10 }}>
              This looks like it belongs on "{listMatch.title}".
            </div>
            <div className="modal-actions">
              <button className="btn" disabled={saving} onClick={() => setListMatch(null)}>Cancel</button>
              <button className="btn" disabled={saving} onClick={() => void keepStandalone()}>
                {saving ? 'Saving…' : 'Keep as its own note'}
              </button>
              <button className="btn primary" disabled={saving} onClick={() => void addToMatchedList()}>
                {saving ? 'Adding…' : `Add to "${listMatch.title}"`}
              </button>
            </div>
          </>
        ) : (
          <div className="modal-actions">
            <button className="btn" disabled={saving} onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={saving || (!text.trim() && !file)} onClick={() => void submit()}>
              {saving ? (status ? 'Checking…' : extractMode ? 'Extracting…' : 'Saving…') : extractMode ? 'Extract & add' : 'Add to pocket'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
