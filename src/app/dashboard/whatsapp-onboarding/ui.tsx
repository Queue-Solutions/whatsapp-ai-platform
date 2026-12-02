'use client';

import { createClient } from '@supabase/supabase-js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { KnowledgeEditor, type Membership } from '@/modules/admin/knowledge-editor';
import '../dashboard.css';

type AuthConfig = { url: string; key: string } | null;
type MetaConfig = { appId: string; configurationId: string; graphVersion: string; tenantId: string; serverReady: boolean };
export function WhatsAppOnboarding({ authConfig, metaConfig }: { authConfig: AuthConfig; metaConfig: MetaConfig }) {
  const db = useMemo(() => authConfig ? createClient(authConfig.url, authConfig.key) : null, [authConfig]);
  const editor = useMemo(() => db ? new KnowledgeEditor(db) : null, [db]);
  const popup = useRef<Window | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [checking, setChecking] = useState(!!db);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Ready to authorize IRAM coexistence.');
  const [error, setError] = useState('');
  const configured = /^\d+$/.test(metaConfig.appId) && /^\d+$/.test(metaConfig.configurationId) && metaConfig.serverReady;
  const canManage = memberships.some(row => row.tenant_id === metaConfig.tenantId && ['owner', 'admin'].includes(row.role));

  useEffect(() => {
    if (!db || !editor) return;
    let active = true;
    void db.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      if (!data.session) { setChecking(false); return; }
      try { setMemberships(await editor.memberships()); }
      catch { setError('Could not verify your workspace access.'); }
      finally { if (active) setChecking(false); }
    }).catch(() => { if (active) { setError('Could not verify your session.'); setChecking(false); } });
    return () => { active = false; };
  }, [db, editor]);

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== popup.current || !event.data || event.data.type !== 'WHATSAPP_SETUP_RESULT') return;
      if (timer.current) clearTimeout(timer.current);
      popup.current = null; setBusy(false);
      if (event.data.setupVerified === true) {
        setStatus('Account and webhook setup verified. Send a fresh message and check the Inbox to verify live delivery.');
      } else {
        const code = typeof event.data.error === 'string' && /^[a-z0-9_]+$/.test(event.data.error) ? event.data.error : 'setup_unavailable';
        const messages: Record<string, string> = {
          coexistence_not_ready: 'Meta has not activated Cloud API coexistence for this number. No registration or migration was attempted.',
          callback_conflict: 'An existing webhook callback differs from this deployment. It was preserved.',
          invalid_state: 'The authorization session expired or could not be verified. Restart setup.',
          authorization_cancelled: 'Meta authorization was cancelled. Connection status has not been verified.',
          meta_access_failed: 'Meta denied an account check or could not be reached. Connection setup is not verified.',
        };
        setStatus('Connection setup is not verified.');
        setError(messages[code] ?? `Setup could not finish (${code}).`);
      }
    }
    window.addEventListener('message', receive);
    return () => { window.removeEventListener('message', receive); if (timer.current) clearTimeout(timer.current); };
  }, []);

  async function launch() {
    if (!db || busy) return;
    // Open synchronously inside the click to avoid Safari's popup blocker.
    const windowRef = window.open('about:blank', 'iram-whatsapp-setup', 'width=700,height=850');
    if (!windowRef) { setError('Allow popups for this site and try again.'); return; }
    popup.current = windowRef;
    setBusy(true); setError(''); setStatus('Opening Meta’s secure authorization window…');
    try {
      const { data } = await db.auth.getSession();
      if (!data.session) throw new Error('Sign in to the dashboard again.');
      const response = await fetch('/api/dashboard/whatsapp-onboarding/start', {
        method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}` }, signal: AbortSignal.timeout(20000),
      });
      const result = await response.json();
      if (!response.ok || typeof result.url !== 'string') throw new Error('Could not start secure Meta setup. Check the server configuration and your workspace access.');
      const authorize = new URL(result.url);
      if (authorize.origin !== 'https://www.facebook.com') throw new Error('Meta authorization URL was not valid.');
      windowRef.location.href = authorize.toString();
      setStatus('Complete the steps in Meta’s window. Choose the existing IRAM business and number.');
      timer.current = setTimeout(() => { popup.current = null; setBusy(false); setError('Meta did not return a setup result. Connection status is not verified.'); }, 600000);
    } catch (failure) {
      windowRef.close(); popup.current = null; setBusy(false);
      setError(failure instanceof Error ? failure.message : 'Could not start secure Meta setup.');
    }
  }

  return <main className="onboarding-page">
    <section className="onboarding-card">
      <div className="eyebrow">IRAM WHATSAPP SETUP</div>
      <h1>Connect the existing Business app number</h1>
      <p className="intro">This launches Meta’s official coexistence flow. It keeps the WhatsApp Business app, current number, chats and groups in place.</p>
      <div className="guidance"><span className="guidance-icon" aria-hidden="true">i</span><div><strong>Choose the existing IRAM assets.</strong><p>Do not create a new WhatsApp account or number. If Meta offers migration, disconnection or deregistration, close the window.</p></div></div>
      {checking ? <p role="status">Checking your access…</p> : !db ? <p className="error">Dashboard authentication is not configured.</p> : !memberships.length ? <p className="error">Sign in to the dashboard first.</p> : !canManage ? <p className="error">Owner or admin access is required.</p> : !configured ? <p className="error">The Meta onboarding configuration is not ready.</p> : <>
        <button className="primary" disabled={busy} onClick={launch}>{busy ? 'Meta setup in progress…' : 'Start IRAM coexistence setup'}</button>
        <p role="status" className="notice">{status}</p>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <p><a href="/dashboard/inbox">Return to Inbox</a></p>
    </section>
  </main>;
}
