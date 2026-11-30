import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useHealth, useRunSummary } from '../lib/hooks.ts';
import { enrichNow, recomputeMap } from '../lib/api.ts';

export function SettingsView() {
  const { data: runs } = useRunSummary();
  const { data: health } = useHealth();
  const [busy, setBusy] = useState<string | null>(null);

  async function run(name: string, fn: () => Promise<unknown>) {
    setBusy(name);
    try { await fn(); } finally { setBusy(null); }
  }

  return (
    <div className="app-shell">
      <div className="top-bar">
        <div className="brand">✨ Pocket</div>
        <Link to="/" className="btn" style={{ marginLeft: 'auto' }}>Back to your pocket</Link>
      </div>

      <div className="main-content">
        <div className="settings-view">
          <section>
            <h3>Credential</h3>
            <div className="stat-row"><span>Scraps saved</span><b>{health?.scrapCount ?? '—'}</b></div>
            <div className="stat-row"><span>Runs on the subscription</span><b>{runs?.onSubscription ?? '—'}</b></div>
            <div className="stat-row"><span>Runs on the API key (reserve tank)</span><b>{runs?.onApiKey ?? '—'}</b></div>
            <div className="stat-row"><span>Failed runs</span><b>{runs?.failed ?? '—'}</b></div>
            <div className="stat-row"><span>Reserve tank available</span><b>{health?.apiFallbackAvailable ? 'yes' : 'no'}</b></div>
            <p style={{ fontSize: 12.5, color: 'var(--text-faint)' }}>
              Pocket tags, sorts and names constellations using your Claude subscription via the Agent SDK —
              no API key needed. Everything above should read 0 on the API key unless you have explicitly
              set an ANTHROPIC_API_KEY as a reserve tank.
            </p>
          </section>

          <section>
            <h3>Maintenance</h3>
            <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
              <button className="btn" disabled={busy === 'enrich'} onClick={() => void run('enrich', enrichNow)}>
                {busy === 'enrich' ? 'Tagging…' : 'Tag pending scraps now'}
              </button>
              <button className="btn" disabled={busy === 'map'} onClick={() => void run('map', recomputeMap)}>
                {busy === 'map' ? 'Charting…' : 'Recompute constellation map'}
              </button>
            </div>
          </section>

          <section>
            <h3>Backups</h3>
            <p style={{ fontSize: 13, color: 'var(--text-dim)' }}>
              Run <code>npm run backup</code> from the Pocket folder to snapshot the database into <code>backups/</code>
              (keeps the newest 30).
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
