'use client';

import { createClient } from '@supabase/supabase-js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { KnowledgeEditor, type Membership } from '@/modules/admin/knowledge-editor';
import '../dashboard.css';

type AuthConfig = { url: string; key: string } | null;
type MetaConfig = { appId: string; configurationId: string; graphVersion: string; tenantId: string; serverReady: boolean };
type FacebookLoginResponse = { status?: string; authResponse?: { code?: string } };
type EmbeddedSignupEvent = {
  type?: string;
  event?: string;
  data?: { error_message?: string; waba_id?: string; phone_number_id?: string };
};

declare global {
  interface Window {
    FB?: {
      init: (options: { appId: string; cookie: boolean; xfbml: boolean; version: string }) => void;
      login: (
        callback: (response: FacebookLoginResponse) => void,
        options: {
          config_id: string;
          response_type: 'code';
          override_default_response_type: true;
          extras: {
            setup: Record<string, never>;
            featureType: 'whatsapp_business_app_onboarding';
            sessionInfoVersion: '3';
          };
        },
      ) => void;
    };
  }
}

function parseEvent(value: unknown): EmbeddedSignupEvent | null {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as EmbeddedSignupEvent;
  } catch {
    return null;
  }
}

export function WhatsAppOnboarding({ authConfig, metaConfig }: { authConfig: AuthConfig; metaConfig: MetaConfig }) {
  const db = useMemo(() => authConfig ? createClient(authConfig.url, authConfig.key) : null, [authConfig]);
  const editor = useMemo(() => db ? new KnowledgeEditor(db) : null, [db]);
  const attempt = useRef<{ code?: string; wabaId?: string; phoneNumberId?: string; submitting?: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const [checking, setChecking] = useState(!!db);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [sdkReady, setSdkReady] = useState(false);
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
    if (!configured || !canManage) return;
    const initialize = () => {
      if (!window.FB) return;
      window.FB.init({ appId: metaConfig.appId, cookie: true, xfbml: false, version: metaConfig.graphVersion });
      setSdkReady(true);
    };
    const existing = document.getElementById('facebook-jssdk');
    if (existing) {
      initialize();
      existing.addEventListener('load', initialize);
      return () => existing.removeEventListener('load', initialize);
    }
    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.onload = initialize;
    script.onerror = () => setError('Meta setup could not load. Refresh and try again.');
    document.head.appendChild(script);
  }, [canManage, configured, metaConfig.appId, metaConfig.graphVersion]);

  useEffect(() => {
    async function complete() {
      const current = attempt.current;
      if (!current?.code || current.submitting || !db) return;
      current.submitting = true;
      clearTimeout(current.timer);
      setStatus('Verifying the account and completing the webhook connection…');
      try {
        const { data } = await db.auth.getSession();
        if (!data.session) throw new Error('sign_in_required');
        const response = await fetch('/api/dashboard/whatsapp-onboarding', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
          body: JSON.stringify({ code: current.code, wabaId: current.wabaId, phoneNumberId: current.phoneNumberId }),
          signal: AbortSignal.timeout(60000),
        });
        current.code = undefined;
        const result = await response.json();
        if (!response.ok || result.setupVerified !== true) {
          const messages: Record<string, string> = {
            coexistence_not_ready: 'Meta has not activated Cloud API coexistence for this number. No registration or migration was attempted.',
            wrong_account: 'Meta returned a different account or number. Choose the existing IRAM account.',
            callback_conflict: 'An existing callback differs from this deployment. It was preserved; the configuration needs review.',
            authorization_exchange_failed: 'Meta authorization could not be exchanged. Restart setup for a fresh authorization code.',
            subscription_uncertain: 'Meta did not confirm the webhook update. Check the subscription before trying again.',
            meta_access_failed: 'Meta denied an account check or could not be reached. The connection was not verified.',
            setup_not_configured: 'Server setup is missing the account ID or production webhook URL.',
          };
          const safeExchangeCode = typeof result.error === 'string' && /^authorization_exchange_failed_\d+(?:_\d+)?$/.test(result.error) ? result.error : null;
          throw new Error(safeExchangeCode ? `Meta rejected the authorization exchange (${safeExchangeCode}). No connection update was attempted.` : messages[result.error] ?? 'Setup could not be verified. The server has not confirmed a working connection.');
        }
        setStatus('Account and webhook setup verified. Send a fresh message and check the Inbox to verify live delivery.');
      } catch (failure) {
        setError(failure instanceof Error && failure.name !== 'TimeoutError' ? failure.message : 'Verification timed out. Check the subscription before restarting setup.');
      } finally { attempt.current = null; setBusy(false); }
    }
    function receive(event: MessageEvent) {
      if (!attempt.current || attempt.current.submitting) return;
      let origin: URL;
      try { origin = new URL(event.origin); } catch { return; }
      if (origin.protocol !== 'https:' || (origin.hostname !== 'facebook.com' && !origin.hostname.endsWith('.facebook.com'))) return;
      const message = parseEvent(event.data);
      if (message?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (message.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        if (!message.data?.waba_id || !/^\d+$/.test(message.data.waba_id)) return;
        attempt.current.wabaId = message.data.waba_id;
        attempt.current.phoneNumberId = message.data.phone_number_id;
        void complete();
      } else if (message.event === 'FINISH') {
        // Existing own-business authorizations may omit session IDs. The server resolves
        // the configured account and requires live Cloud API coexistence evidence.
        void complete();
      } else if (message.event === 'ERROR' || message.event === 'CANCEL') {
        clearTimeout(attempt.current.timer);
        attempt.current = null; setBusy(false);
        setError('Meta setup was cancelled or failed. Connection status has not been verified.');
      }
    }
    // The login callback and session event may arrive in either order.
    function authorized() { void complete(); }
    window.addEventListener('message', receive);
    window.addEventListener('whatsapp-authorization-ready', authorized);
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('whatsapp-authorization-ready', authorized);
      clearTimeout(attempt.current?.timer);
      attempt.current = null;
    };
  }, [db]);

  function launch() {
    if (!window.FB || !sdkReady || busy) return;
    const current: NonNullable<typeof attempt.current> = {};
    attempt.current = current;
    current.timer = setTimeout(() => { if (attempt.current === current && !current.submitting) { attempt.current = null; setBusy(false); setError('Meta did not return authorization. Setup is not verified.'); } }, 180000);
    setBusy(true); setError('');
    setStatus('Complete the steps in Meta’s secure window. Choose the existing IRAM business and number.');
    window.FB.login(response => {
      if (attempt.current !== current) return;
      if (response.authResponse?.code) {
        current.code = response.authResponse.code;
        setStatus('Meta authorization received. Checking the existing account on the server…');
        window.dispatchEvent(new Event('whatsapp-authorization-ready'));
      } else {
        clearTimeout(current.timer); attempt.current = null;
        setBusy(false); setStatus('Meta setup was not completed. Connection status has not been verified.');
      }
    }, {
      config_id: metaConfig.configurationId,
      response_type: 'code',
      override_default_response_type: true,
      extras: {
        setup: {},
        featureType: 'whatsapp_business_app_onboarding',
        sessionInfoVersion: '3',
      },
    });
  }

  return <main className="onboarding-page">
    <section className="onboarding-card">
      <div className="eyebrow">IRAM WHATSAPP SETUP</div>
      <h1>Connect the existing Business app number</h1>
      <p className="intro">This launches Meta’s official coexistence flow. It keeps the WhatsApp Business app, current number, chats and groups in place.</p>
      <div className="guidance"><span className="guidance-icon" aria-hidden="true">i</span><div><strong>Choose the existing IRAM assets.</strong><p>Do not create a new WhatsApp account or number. If Meta offers migration, disconnection or deregistration, close the window.</p></div></div>
      {checking ? <p role="status">Checking your access…</p> : !db ? <p className="error">Dashboard authentication is not configured.</p> : !memberships.length ? <p className="error">Sign in to the dashboard first.</p> : !canManage ? <p className="error">Owner or admin access is required.</p> : !configured ? <p className="error">The Meta onboarding configuration is not ready.</p> : <>
        <button className="primary" disabled={!sdkReady || busy} onClick={launch}>{busy ? 'Meta setup in progress…' : sdkReady ? 'Start IRAM coexistence setup' : 'Loading Meta setup…'}</button>
        <p role="status" className="notice">{status}</p>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <p><a href="/dashboard/inbox">Return to Inbox</a></p>
    </section>
  </main>;
}
