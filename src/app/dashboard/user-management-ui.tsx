'use client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Membership } from '@/modules/admin/knowledge-editor';
import { normalizeUsername, usernamePattern, type DashboardRole } from '@/modules/admin/dashboard-roles';
import type { DashboardUser } from '@/modules/admin/dashboard-users';

const roleLabel: Record<string, string> = { owner: 'Owner', admin: 'Admin', agent: 'Not admin', viewer: 'Viewer' };

/** "User management" button and pop-up. Shown only to owners and admins; the server checks again. */
export function UserManagement({ db, memberships }: { db: SupabaseClient; memberships: Membership[] }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="secondary new-user-button" onClick={() => setOpen(true)}>User management</button>
    {open && <UserManagementDialog db={db} memberships={memberships} onClose={() => setOpen(false)} />}
  </>;
}

async function call(db: SupabaseClient, method: 'GET' | 'POST' | 'DELETE', query: string, payload?: unknown) {
  const { data, error } = await db.auth.getSession();
  if (error || !data.session) throw new Error('Please sign in again.');
  const response = await fetch(`/api/dashboard/users${query}`, { method, cache: 'no-store', signal: AbortSignal.timeout(25000),
    headers: { Authorization: `Bearer ${data.session.access_token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined });
  const body = await response.json().catch(() => ({})) as { error?: string; users?: DashboardUser[] };
  if (!response.ok) throw new Error(body.error ?? 'Something went wrong. Please try again.');
  return body;
}
const failure = (e: unknown) => e instanceof Error && e.name !== 'TimeoutError' ? e.message : 'Something went wrong. Please try again.';

function UserManagementDialog({ db, memberships, onClose }: { db: SupabaseClient; memberships: Membership[]; onClose: () => void }) {
  const [tenant, setTenant] = useState(memberships[0]?.tenant_id ?? '');
  const [users, setUsers] = useState<DashboardUser[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(''); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    void call(db, 'GET', `?tenant=${encodeURIComponent(tenant)}`).then(body => { if (active) { setUsers(body.users ?? []); setError(''); } })
      .catch(e => { if (active) { setUsers([]); setError(failure(e)); } });
    return () => { active = false; };
  }, [db, tenant, reload]);
  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close);
  }, [busy, onClose]);
  async function remove(user: DashboardUser) {
    if (busy || !window.confirm(`Delete ${user.name}? They will be signed out of this business and can no longer sign in to it.`)) return;
    setBusy(user.id); setError(''); setNotice('');
    try { await call(db, 'DELETE', '', { tenant, user: user.id }); setNotice(`${user.name} was deleted.`); setReload(n => n + 1); }
    catch (e) { setError(failure(e)); } finally { setBusy(''); }
  }
  const onCreated = useCallback((message: string) => { setAdding(false); setError(''); setNotice(message); setReload(n => n + 1); }, []);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <section className="login-card modal-card user-management" role="dialog" aria-modal="true" aria-labelledby="user-management-title">
      <div className="user-management-heading"><div><h2 id="user-management-title">User management</h2><p>Everyone who can sign in to this business’s dashboard.</p></div>
        <button type="button" className="text-button" disabled={!!busy} onClick={onClose} aria-label="Close">✕</button></div>
      {memberships.length > 1 && <label>Business<select value={tenant} disabled={!!busy || adding} onChange={e => { setTenant(e.target.value); setUsers(null); setNotice(''); }}>{memberships.map(m => <option key={m.tenant_id} value={m.tenant_id}>{m.name}</option>)}</select></label>}
      {error && <p className="error" role="alert">{error}</p>}{notice && <p className="success" role="status">{notice}</p>}
      {users === null ? <p role="status">Loading users…</p> : <ul className="user-list">{users.map(user => <li key={user.id}>
        <div><strong dir="auto">{user.name}{user.you && <em> (you)</em>}</strong><small>{user.lastSignInAt ? `Last signed in ${new Date(user.lastSignInAt).toLocaleString()}` : 'Has not signed in yet'}</small></div>
        <span className={`badge role-${user.role}`}>{roleLabel[user.role] ?? user.role}</span>
        {user.role !== 'owner' && !user.you ? <button type="button" className="text-button danger" disabled={!!busy} onClick={() => void remove(user)}>{busy === user.id ? 'Deleting…' : 'Delete'}</button> : <span className="user-list-spacer" />}
      </li>)}</ul>}
      {adding ? <AddUserForm db={db} tenant={tenant} onCreated={onCreated} onCancel={() => setAdding(false)} />
        : <button type="button" className="primary" disabled={!!busy || !tenant} onClick={() => { setAdding(true); setNotice(''); }}>+ Add user</button>}
    </section>
  </div>;
}

function AddUserForm({ db, tenant, onCreated, onCancel }: { db: SupabaseClient; tenant: string; onCreated: (message: string) => void; onCancel: () => void }) {
  const [role, setRole] = useState<DashboardRole>('agent');
  const [username, setUsername] = useState(''); const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const name = normalizeUsername(username);
    if (!usernamePattern.test(name)) { setError('Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores.'); return; }
    if (password.length < 8) { setError('Passwords need at least 8 characters.'); return; }
    setBusy(true); setError('');
    try {
      await call(db, 'POST', '', { tenant, username: name, password, role });
      onCreated(`${name} can now sign in with this username and password${role === 'admin' ? ' and has full access.' : ' and can open the Inbox and Blacklist.'}`);
    } catch (e) { setError(failure(e)); setBusy(false); }
  }
  return <form className="add-user-form" onSubmit={submit}>
    <h3>Add user</h3><p>Share the username and password with them yourself.</p>
    <fieldset className="role-options" disabled={busy}><legend>Role</legend>
      <label className={role === 'admin' ? 'selected' : ''}><input type="radio" name="role" value="admin" checked={role === 'admin'} onChange={() => setRole('admin')} /><strong>Admin</strong><small>Full dashboard, including user management.</small></label>
      <label className={role === 'agent' ? 'selected' : ''}><input type="radio" name="role" value="agent" checked={role === 'agent'} onChange={() => setRole('agent')} /><strong>Not admin</strong><small>Inbox and Blacklist only.</small></label>
    </fieldset>
    <label>Username<input ref={first} value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} required disabled={busy} placeholder="e.g. sara.maadi" /></label>
    <label>Password<input value={password} onChange={e => setPassword(e.target.value)} type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={8} maxLength={72} required disabled={busy} /></label>
    <label className="checkbox-label"><input type="checkbox" checked={showPassword} onChange={e => setShowPassword(e.target.checked)} disabled={busy} /> Show password</label>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="add-user-actions"><button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button><button className="primary" disabled={busy || !tenant}>{busy ? 'Creating…' : 'Confirm'}</button></div>
  </form>;
}
