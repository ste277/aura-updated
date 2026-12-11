'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useSessionFetch } from '../../../lib/sessionOperation';

interface Connection {
  clientId: string;
  label: string;
  connectedAt: number | null;
}

type State = { kind: 'loading' } | { kind: 'signed_out' } | { kind: 'error' } | { kind: 'ready'; connections: Connection[] };

export function ConnectedAppsClient() {
  // 39309 (AUTH + Android convergence): account-scoped requests go through the ONE transport, bound to the session
  // generation this component mounted in (it states the account; a continuation after an account change is refused).
  const sessionFetch = useSessionFetch();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await sessionFetch('/api/mcp/connections', { cache: 'no-store' });
      if (res.status === 401) return setState({ kind: 'signed_out' });
      if (!res.ok) return setState({ kind: 'error' });
      const data = (await res.json()) as { connections: Connection[] };
      setState({ kind: 'ready', connections: data.connections });
    } catch {
      setState({ kind: 'error' });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function disconnect(c: Connection) {
    setBusy(c.clientId);
    setNotice(null);
    try {
      const res = await sessionFetch('/api/mcp/connections', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId: c.clientId }) });
      setNotice(res.ok ? `${c.label} was disconnected. Its access ended immediately; to use it with Aura again, connect it again from the assistant.` : 'Disconnecting failed. Try again.');
    } catch {
      setNotice('Disconnecting failed. Check your connection and try again.');
    } finally {
      setBusy(null);
      void load();
    }
  }

  return (
    <main style={{ maxWidth: 560, margin: '48px auto', padding: '0 16px', fontFamily: 'var(--as-font-body)', color: 'var(--as-text)' }}>
      <h1 style={{ fontSize: 22 }}>Connected assistants</h1>
      {/* REL-01 (O-7): what connecting, disconnecting and signing out do (no behaviour change). */}
      <p>
        An assistant you connect can only find suitable times for activities (read-only). Its access lasts a short time; when it ends, the
        assistant asks you to connect again (sign in to Aura and approve).
      </p>
      <p>
        Signing out of Aura does not disconnect assistants. Disconnect them here to stop their access immediately. If a different Aura account
        connects an assistant in the same browser, the connections made earlier in that browser end too.
      </p>
      {notice ? <p role="status">{notice}</p> : null}
      {state.kind === 'loading' ? <p>Loading…</p> : null}
      {state.kind === 'signed_out' ? (
        <p>
          Your session has ended. <a href="/">Sign in</a> to manage connected assistants.
        </p>
      ) : null}
      {state.kind === 'error' ? <p>Connected assistants could not be loaded. Try again later.</p> : null}
      {state.kind === 'ready' && state.connections.length === 0 ? <p>No assistants are connected to your Aura account.</p> : null}
      {state.kind === 'ready' && state.connections.length > 0 ? (
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {state.connections.map((c) => (
            <li key={c.clientId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderBottom: '1px solid var(--as-border)' }}>
              <span>
                <strong>{c.label}</strong>
                <br />
                <small>Read-only access to Aura's timing search{c.connectedAt ? ` · connected ${new Date(c.connectedAt * 1000).toLocaleDateString()}` : ''}</small>
              </span>
              <button type="button" disabled={busy === c.clientId} onClick={() => void disconnect(c)} style={{ padding: '8px 14px' }}>
                {busy === c.clientId ? 'Disconnecting…' : 'Disconnect'}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}
