'use client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useRef, useState } from 'react';
import { branchCoordinates, formatCoordinates } from '@/modules/knowledge/questionnaire';

type Status = '' | 'checking' | 'found' | 'missing' | 'failed';
/**
 * The branch's exact location. Filled from the Google Maps link when the link
 * contains coordinates; otherwise the admin pastes them from Google Maps.
 */
export function BranchCoordinates({ db, latitude, longitude, mapsUrl, disabled, onChange }: {
  db: SupabaseClient; latitude?: string; longitude?: string; mapsUrl?: string; disabled: boolean;
  onChange: (latitude: string, longitude: string) => void;
}) {
  const [text, setText] = useState(() => formatCoordinates(latitude, longitude));
  const [status, setStatus] = useState<Status>('');
  const lastLink = useRef(mapsUrl ?? '');
  const request = useRef(0);
  const set = (value: string) => {
    setText(value);
    const parsed = branchCoordinates(value);
    if (!value.trim()) onChange('', '');
    else if (parsed) onChange(String(parsed.latitude), String(parsed.longitude));
    // An unreadable value is kept as typed so saving explains how to fix it.
    else onChange(value.trim(), '');
  };
  async function fromLink(link: string) {
    const id = ++request.current;
    const direct = branchCoordinates(link);
    if (direct) { set(`${direct.latitude}, ${direct.longitude}`); setStatus('found'); return; }
    setStatus('checking');
    try {
      const { data, error } = await db.auth.getSession();
      if (error || !data.session) throw new Error('signed out');
      const response = await fetch('/api/dashboard/branch-location', { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(12000),
        headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: link }) });
      const body = await response.json() as { found?: boolean; latitude?: number; longitude?: number };
      if (id !== request.current) return;
      if (response.ok && body.found && body.latitude != null && body.longitude != null) { set(`${body.latitude}, ${body.longitude}`); setStatus('found'); }
      else setStatus(response.ok ? 'missing' : 'failed');
    } catch { if (id === request.current) setStatus('failed'); }
  }
  // A new link replaces the location; typing in the link field waits for a pause.
  useEffect(() => {
    const link = (mapsUrl ?? '').trim();
    if (link === lastLink.current) return;
    lastLink.current = link;
    const timer = setTimeout(() => { if (link) void fromLink(link); else setStatus(''); }, link ? 700 : 0);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapsUrl]);
  const empty = !text.trim(), invalid = !empty && !branchCoordinates(text);
  return <label className="wide">Exact location (coordinates)
    <span className="field-note">Used to find the nearest branch. In Google Maps, long-press the branch and copy the numbers, e.g. 30.0893, 31.3279.</span>
    <span className="coordinates-row"><input dir="ltr" type="text" inputMode="decimal" maxLength={60} value={text} disabled={disabled} placeholder="30.0893, 31.3279" onChange={e => { request.current++; setStatus(''); set(e.target.value); }} />
      {!!mapsUrl?.trim() && <button type="button" className="secondary" disabled={disabled || status === 'checking'} onClick={() => void fromLink(mapsUrl.trim())}>{status === 'checking' ? 'Reading link…' : 'Get from link'}</button>}</span>
    {invalid ? <span className="field-note warning">Enter two numbers separated by a comma, e.g. 30.0893, 31.3279.</span>
      : status === 'found' ? <span className="field-note success-note">Exact location read from the Google Maps link.</span>
      : status === 'missing' && empty ? <span className="field-note warning">This link doesn’t include the exact location. Copy the coordinates from Google Maps into this field.</span>
      : status === 'failed' && empty ? <span className="field-note warning">Couldn’t read the link right now. Paste the coordinates instead.</span>
      : empty && mapsUrl?.trim() ? <span className="field-note warning">Without coordinates this branch can only be placed roughly, or left out of nearest-branch answers.</span> : null}
  </label>;
}
