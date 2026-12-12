'use client';

import React, { useEffect, useState } from 'react';
import {
  DELETION_BUSY_MESSAGE,
  DELETION_DONE_MESSAGE,
  DELETION_NOT_DELETED_MESSAGE,
  DELETION_UNKNOWN_MESSAGE,
  checkPendingDeletion,
  pendingDeletion,
  performAccountDeletion,
  type DeletionDeps,
} from '../../../lib/accountDeletionClient';
import { downloadBound, downloadResultMessage } from '../../../lib/boundDownload';

/** Survives the remount that the end of the transition causes (the account changes to signed out). */
const DONE_KEY = 'aura_account_deletion_done_v1';
const RETENTION_LINE =
  'Copies may remain for a limited time in encrypted backups and service-provider logs, which are removed on their normal schedules and never used to restore your account.';

type View =
  | { kind: 'form' }
  | { kind: 'working' }
  | { kind: 'reauth' }
  | { kind: 'unknown' }
  | { kind: 'done'; incomplete: boolean };

function readDone(): { incomplete: boolean } | null {
  try {
    const v = sessionStorage.getItem(DONE_KEY);
    return v ? { incomplete: v === 'incomplete' } : null;
  } catch {
    return null;
  }
}

const page: React.CSSProperties = { maxWidth: 520, margin: '32px auto', padding: '0 16px 48px', fontFamily: 'var(--as-font-body)', color: 'var(--as-text, #f8fafc)', lineHeight: 1.5 };
const button: React.CSSProperties = { minHeight: 44, width: '100%', borderRadius: 12, border: 'none', fontSize: 16, fontWeight: 700, cursor: 'pointer' };
const danger: React.CSSProperties = { ...button, background: '#fb6b6b', color: '#0b1020' };
const secondary: React.CSSProperties = { ...button, background: 'transparent', color: 'inherit', border: '1px solid #475569' };

const assignLocation = (url: string) => window.location.assign(url);

export function AccountDeleteClient({ account, navigate = assignLocation }: { account: string | null; navigate?: (url: string) => void }) {
  const [view, setView] = useState<View>({ kind: 'form' });
  const [typed, setTyped] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);

  useEffect(() => {
    const done = readDone();
    if (done) setView({ kind: 'done', incomplete: done.incomplete });
    else if (pendingDeletion()) setView({ kind: 'unknown' });
  }, []);

  const deps: DeletionDeps = { fetch: (i, n) => fetch(i, n), confirm: (m) => window.confirm(m) };

  const finish = (r: Awaited<ReturnType<typeof performAccountDeletion>>) => {
    if (r.outcome === 'deleted') {
      try {
        sessionStorage.setItem(DONE_KEY, r.localCleanup === 'incomplete' ? 'incomplete' : 'complete');
      } catch {
        /* the done view below still shows in this mount */
      }
      setView({ kind: 'done', incomplete: r.localCleanup === 'incomplete' });
      return;
    }
    if (r.outcome === 'reauth_required') return setView({ kind: 'reauth' });
    if (r.outcome === 'unknown') return setView({ kind: 'unknown' });
    setView({ kind: 'form' });
    if (r.outcome === 'busy') setMessage(DELETION_BUSY_MESSAGE);
    else if (r.outcome === 'not_deleted' || r.outcome === 'failed') setMessage(DELETION_NOT_DELETED_MESSAGE);
  };

  const onDelete = async () => {
    if (typed !== 'DELETE') return;
    setMessage(null);
    setView({ kind: 'working' });
    finish(await performAccountDeletion(deps));
  };

  const onCheckAgain = async () => {
    setMessage(null);
    const r = await checkPendingDeletion(deps);
    if (r.outcome === 'no_pending') {
      navigate('/delete-account');
      return;
    }
    if (r.outcome === 'unknown' || r.outcome === 'busy') {
      setMessage(DELETION_UNKNOWN_MESSAGE);
      return;
    }
    finish(r);
  };

  if (view.kind === 'done') {
    return (
      <main style={page}>
        <h1 style={{ fontSize: 24 }}>Account deleted</h1>
        <p role="status">{DELETION_DONE_MESSAGE}</p>
        <p>{RETENTION_LINE}</p>
        <p>Signing in again with this email creates a new, empty account.</p>
        {view.incomplete && <p>Some data on this device couldn&apos;t be removed automatically. It can&apos;t be sent to any account. You can clear it in your browser or app settings.</p>}
        <a href="/" style={{ display: 'inline-block', minHeight: 44, lineHeight: '44px' }} onClick={() => { try { sessionStorage.removeItem(DONE_KEY); } catch { /* ignore */ } }}>
          Go to Aura
        </a>
      </main>
    );
  }

  if (view.kind === 'unknown') {
    return (
      <main style={page}>
        <h1 style={{ fontSize: 24 }}>Checking your deletion</h1>
        <p role="status">{message ?? DELETION_UNKNOWN_MESSAGE}</p>
        <button type="button" style={secondary} onClick={() => void onCheckAgain()}>Check again</button>
      </main>
    );
  }

  if (account === null) {
    // Review SF-3: never the ordinary sign-in here -- it would create an account. The public page verifies the
    // email with intent=delete, which never does.
    return (
      <main style={page}>
        <h1 style={{ fontSize: 24 }}>Sign in to delete your account</h1>
        <p>Verify your email to continue. If no Aura account uses it, nothing is created.</p>
        <a href="/delete-account" style={{ display: 'inline-block', minHeight: 44, lineHeight: '44px', fontWeight: 600 }}>
          Continue with your email
        </a>
      </main>
    );
  }

  if (view.kind === 'reauth') {
    // Final review F3: re-authentication also goes through intent=delete, so a mistyped email or an account
    // deleted meanwhile can never create an account.
    return (
      <main style={page}>
        <h1 style={{ fontSize: 24 }}>Sign in again to continue</h1>
        <p>For your security, deleting your account needs a sign-in from the last 10 minutes.</p>
        <a href="/delete-account" style={{ display: 'inline-block', minHeight: 44, lineHeight: '44px', fontWeight: 600 }}>
          Verify your email
        </a>
      </main>
    );
  }

  const working = view.kind === 'working';
  return (
    <main style={page}>
      <h1 style={{ fontSize: 24 }}>Delete your account</h1>
      <p>This permanently deletes your Aura account and everything in it:</p>
      <ul>
        <li>your profile, birth details and locations</li>
        <li>plans, activity logs, habits, goals and daily check-ins</li>
        <li>your people, groups and Moments</li>
        <li>reminders, preferences and connected assistants</li>
      </ul>
      <p>Deletion can&apos;t be undone. You&apos;ll be signed out on every device.</p>
      <p>
        Want a copy first?{' '}
        <button
          type="button"
          style={{ background: 'none', border: 'none', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', minHeight: 44, padding: 0, font: 'inherit' }}
          onClick={async () => setExportNote(downloadResultMessage(await downloadBound('/api/users/export', 'aura-export.json')))}
        >
          Export your data
        </button>
      </p>
      {exportNote && <p role="status">{exportNote}</p>}
      <label htmlFor="delete-confirm" style={{ display: 'block', margin: '16px 0 8px', fontWeight: 600 }}>
        Type DELETE to confirm
      </label>
      <input
        id="delete-confirm"
        value={typed}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        onChange={(e) => setTyped(e.target.value)}
        disabled={working}
        style={{ width: '100%', minHeight: 44, fontSize: 16, padding: '0 12px', borderRadius: 10, border: '1px solid #475569', background: 'transparent', color: 'inherit', boxSizing: 'border-box' }}
      />
      {message && (
        <p role="alert" style={{ marginTop: 12 }}>
          {message}
        </p>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 16 }}>
        <button type="button" style={{ ...danger, opacity: typed === 'DELETE' && !working ? 1 : 0.5 }} disabled={typed !== 'DELETE' || working} onClick={() => void onDelete()}>
          {working ? 'Deleting…' : 'Permanently delete my account'}
        </button>
        <a href="/" style={{ ...secondary, display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none', boxSizing: 'border-box' }}>
          Cancel
        </a>
      </div>
    </main>
  );
}
