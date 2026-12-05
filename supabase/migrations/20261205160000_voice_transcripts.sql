-- The assistant answers voice notes from their transcript.
-- The worker stores the transcript as the voice note's text, once, only while it
-- holds the job lease, and only on an inbound audio message that has no text yet.
-- The audio itself is never stored. Only the service role may call this.
begin;

create or replace function public.record_voice_transcript(p_job uuid,p_lease uuid,p_text text)
returns boolean language plpgsql set search_path='' as $$
declare j public.message_jobs;
begin
  if p_text is null or btrim(p_text)='' or char_length(p_text)>16384 then raise exception 'Invalid transcript'; end if;
  select * into j from public.message_jobs where id=p_job for update;
  if j.id is null or j.state<>'processing' or j.lease_token is distinct from p_lease or j.leased_until<now() then raise exception 'Invalid job lease'; end if;
  update public.messages set body=p_text
    where id=j.inbound_message_id and tenant_id=j.tenant_id and direction='inbound' and message_type='audio' and body is null;
  return found;
end; $$;

revoke all on function public.record_voice_transcript(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.record_voice_transcript(uuid,uuid,text) to service_role;
commit;
