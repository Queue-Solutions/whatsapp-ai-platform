'use client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useRef, useState } from 'react';
import type { Membership } from '@/modules/admin/knowledge-editor';
import { normalizeUsername, usernamePattern, type DashboardRole } from '@/modules/admin/dashboard-roles';

/** "New user" button and form. Shown only to owners and admins; the server checks again. */
export function NewUser({ db, memberships }: { db: SupabaseClient; memberships: Membership[] }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="secondary new-user-button" onClick={() => setOpen(true)}>+ New user</button>
    {open && <NewUserDialog db={db} memberships={memberships} onClose={() => setOpen(false)} />}
  </>;
}

function NewUserDialog({ db, memberships, onClose }: { db: SupabaseClient; memberships: Membership[]; onClose: () => void }) {
  const [tenant, setTenant] = useState(memberships[0]?.tenant_id ?? '');
  const [role, setRole] = useState<DashboardRole>('agent');
  const [username, setUsername] = useState(''); const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [created, setCreated] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close);
  }, [busy, onClose]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const name = normalizeUsername(username);
    if (!usernamePattern.test(name)) { setError('Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores.'); return; }
    if (password.length < 8) { setError('Passwords need at least 8 characters.'); return; }
    setBusy(true); setError(''); setCreated('');
    try {
      const { data, error: sessionError } = await db.auth.getSession();
      if (sessionError || !data.session) throw new Error('Please sign in again.');
      const response = await fetch('/api/dashboard/users', { method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant, username: name, password, role }), signal: AbortSignal.timeout(25000) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? 'Could not create the user. Please try again.');
      setCreated(`${name} can now sign in with this username and password${role === 'admin' ? ' and has full access.' : ' and can open the Inbox and Blacklist.'}`);
      setUsername(''); setPassword(''); setShowPassword(false);
    } catch (e) { setError(e instanceof Error && e.name !== 'TimeoutError' ? e.message : 'Could not create the user. Please try again.'); }
    finally { setBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <form className="login-card modal-card" role="dialog" aria-modal="true" aria-labelledby="new-user-title" onSubmit={submit}>
      <h2 id="new-user-title">New user</h2><p>Create a sign-in for a team member. Share the username and password with them yourself.</p>
      <fieldset className="role-options" disabled={busy}><legend>Role</legend>
        <label className={role === 'admin' ? 'selected' : ''}><input type="radio" name="role" value="admin" checked={role === 'admin'} onChange={() => setRole('admin')} /><strong>Admin</strong><small>Full dashboard, including adding users.</small></label>
        <label className={role === 'agent' ? 'selected' : ''}><input type="radio" name="role" value="agent" checked={role === 'agent'} onChange={() => setRole('agent')} /><strong>Not admin</strong><small>Inbox and Blacklist only.</small></label>
      </fieldset>
      {memberships.length > 1 && <label>Business<select value={tenant} disabled={busy} onChange={e => setTenant(e.target.value)}>{memberships.map(m => <option key={m.tenant_id} value={m.tenant_id}>{m.name}</option>)}</select></label>}
      <label>Username<input ref={first} value={username} onChange={e => { setUsername(e.target.value); setCreated(''); }} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} required disabled={busy} placeholder="e.g. sara.maadi" /></label>
      <label>Password<input value={password} onChange={e => { setPassword(e.target.value); setCreated(''); }} type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={8} maxLength={72} required disabled={busy} /></label>
      <label className="checkbox-label"><input type="checkbox" checked={showPassword} onChange={e => setShowPassword(e.target.checked)} disabled={busy} /> Show password</label>
      {error && <p className="error" role="alert">{error}</p>}{created && <p className="success" role="status">{created}</p>}
      <button className="primary" disabled={busy || !tenant}>{busy ? 'Creating…' : 'Confirm'}</button>
      <button type="button" className="text-button" disabled={busy} onClick={onClose}>{created ? 'Done' : 'Cancel'}</button>
    </form>
  </div>;
}
