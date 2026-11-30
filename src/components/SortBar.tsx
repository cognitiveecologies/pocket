import { useRef, useState } from 'react';
import type { Lens } from '../../shared/types.ts';
import { runSort } from '../lib/api.ts';

export function SortBar({
  pocketId, onLens,
}: {
  pocketId: string | null;
  onLens: (lens: Lens) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [status, setStatus] = useState('');
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  async function submit(overridePrompt?: string) {
    const q = (overridePrompt ?? prompt).trim();
    if (!q || running) return;
    setRunning(true);
    setStatus('Looking…');
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await runSort({ prompt: q, pocketId }, (event) => {
        if (event.type === 'text' && event.text) setStatus((s) => (s === 'Looking…' ? event.text! : `${s}\n${event.text}`));
        if (event.type === 'lens' && event.lens) {
          setStatus('');
          onLens(event.lens);
        }
        if (event.type === 'error') setStatus(event.error ?? 'Something went wrong.');
      }, controller.signal);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="sort-bar">
      <div className="sort-input-row">
        <input
          placeholder={'Sort your pocket — "everything about this character", "ideas I haven\'t looked at in a while", "what I added last summer"'}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        />
        <button className="sort-submit" disabled={running || !prompt.trim()} onClick={() => void submit()}>
          {running ? 'Sorting…' : 'Sort'}
        </button>
      </div>
      {status && <div className="sort-status">{status}</div>}
    </div>
  );
}
