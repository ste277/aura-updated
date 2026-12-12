'use client';

import React, { useState } from 'react';
import { requestSignInCode, verifySignInCode } from '../../lib/signInCode';

const page: React.CSSProperties = { maxWidth: 560, margin: '32px auto', padding: '0 16px 48px', fontFamily: 'var(--as-font-body)', color: 'var(--as-text, #f8fafc)', lineHeight: 1.5 };
const field: React.CSSProperties = { width: '100%', minHeight: 44, fontSize: 16, padding: '0 12px', borderRadius: 10, border: '1px solid #475569', background: 'transparent', color: 'inherit', boxSizing: 'border-box' };
const button: React.CSSProperties = { minHeight: 44, width: '100%', marginTop: 12, borderRadius: 12, border: 'none', fontSize: 16, fontWeight: 700, cursor: 'pointer', background: '#e2e8f0', color: '#0b1020' };

type Step = { kind: 'email' } | { kind: 'code' } | { kind: 'no_account'; message: string };

const assignLocation = (url: string) => window.location.assign(url);

export function DeleteAccountPublicClient({ navigate = assignLocation }: { navigate?: (url: string) => void } = {}) {
  const [step, setStep] = useState<Step>({ kind: 'email' });
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const sendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const r = await requestSignInCode({ email: email.trim(), intent: 'delete' });
    setBusy(false);
    if (r.kind !== 'SENT') return setMessage(r.message);
    // The same answer whether or not an account exists for this email.
    setStep({ kind: 'code' });
    if (r.devLoginCode) setMessage(`Development code: ${r.devLoginCode}`);
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const r = await verifySignInCode({ email: email.trim(), code: code.trim(), intent: 'delete' });
    setBusy(false);
    if (r.kind === 'VERIFIED') return navigate('/account/delete');
    if (r.kind === 'NO_ACCOUNT') return setStep({ kind: 'no_account', message: r.message });
    setMessage(r.message);
  };

  return (
    <main style={page}>
      <h1 style={{ fontSize: 26 }}>Delete your Aura account</h1>
      <p>You can delete your Aura account and its data here, without the app.</p>
      <h2 style={{ fontSize: 18 }}>What is deleted</h2>
      <p>
        Your account, profile, birth details and locations; plans, activity logs, habits, goals and check-ins; your people, groups and
        Moments; reminders, preferences and connected assistants. Every device is signed out.
      </p>
      <h2 style={{ fontSize: 18 }}>What may remain for a limited time</h2>
      <p>
        Copies may remain for a limited time in encrypted backups and service-provider logs (for example, the sign-in emails we sent), which are
        removed on their normal schedules and never used to restore your account.
      </p>
      <h2 style={{ fontSize: 18 }}>Steps</h2>
      <ol>
        <li>Enter the email you use for Aura. We send a 6-digit code.</li>
        <li>Enter the code.</li>
        <li>Confirm the deletion on the next screen.</li>
      </ol>

      {step.kind === 'no_account' ? (
        <p role="status">{step.message}</p>
      ) : step.kind === 'email' ? (
        <form onSubmit={sendCode}>
          <label htmlFor="delete-email" style={{ display: 'block', margin: '8px 0', fontWeight: 600 }}>Email</label>
          <input id="delete-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} style={field} />
          <button type="submit" style={button} disabled={busy}>{busy ? 'Sending…' : 'Send code'}</button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <p>If an Aura account uses {email.trim()}, we sent it a code.</p>
          <label htmlFor="delete-code" style={{ display: 'block', margin: '8px 0', fontWeight: 600 }}>6-digit code</label>
          <input id="delete-code" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} style={field} />
          <button type="submit" style={button} disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
        </form>
      )}
      {message && <p role="alert" style={{ marginTop: 12 }}>{message}</p>}

      <h2 style={{ fontSize: 18, marginTop: 32 }}>Can&apos;t use your email?</h2>
      <p>Contact Aura support and we will help you. (Support contact: to be confirmed before release.)</p>
    </main>
  );
}
