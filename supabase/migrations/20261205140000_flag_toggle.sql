-- One Flag / Remove flag control in the Inbox header.
-- A flag (manual, complaint, customer request, missing information...) is a
-- label on the conversation, separate from "Reply personally":
--   * reply   no longer invents a "Flagged by you" reason;
--   * flag    keeps an in-progress personal reply in progress;
--   * unflag  removes the label (and the complaint mark) without changing
--             whether the assistant is on. The transcript and audit history
--             stay; an ended ticket's pending callback ends with it, exactly as
--             on pause/resume (reset_followup_on_resume).
begin;

alter table public.conversation_events drop constraint if exists conversation_events_event_type_check;
alter table public.conversation_events add constraint conversation_events_event_type_check check(event_type in (
  'paused','resumed','manual_reply','human_requested','complaint','flagged','reply_personally','resolved',
  'complaint_removed','customer_follow_up','knowledge_gap','career_application','moderation_review','customer_resumed',
  'agent_context_reset','human_app_reply','unflagged'
));

create or replace function public.manage_conversation_attention(p_conversation uuid,p_action text,p_expected timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare c public.conversations; event_name text;
begin
  if p_action is null or p_action not in ('reply','pause','resolve','resume','flag','unflag','complaint','remove_complaint') or p_expected is null then raise exception 'Invalid attention action'; end if;
  select * into c from public.conversations where id=p_conversation
    and public.is_tenant_member(tenant_id,array['owner','admin','agent']) for update;
  if c.id is null then raise exception 'Conversation access denied'; end if;
  if c.updated_at is distinct from p_expected then raise exception 'Conversation changed; refresh first'; end if;
  if c.status<>'open' then raise exception 'Conversation is closed'; end if;
  if p_action='remove_complaint' then
    if not c.is_complaint then return; end if;
    update public.conversations set is_complaint=false,
      attention_reason=case when attention_reason='complaint' then 'manual' else attention_reason end,
      attention_summary=case when attention_reason='complaint' then 'Complaint label removed. Review or resolve this conversation.' else attention_summary end,
      automation_epoch=automation_epoch+1 where id=c.id;
    event_name:='complaint_removed';
  elsif p_action='unflag' then
    if c.attention_reason is null and not c.is_complaint then return; end if;
    update public.conversations set is_complaint=false,attention_reason=null,attention_summary='',attention_message_id=null,
      attention_state=case when c.attention_state='in_progress' then 'in_progress' else 'none' end,
      attention_since=case when c.attention_state='in_progress' then c.attention_since else null end,
      resolved_at=null
      where id=c.id;
    event_name:='unflagged';
  else
    if p_action in ('pause','resume') and c.attention_state='none'
      and c.automation_mode=(case when p_action='pause' then 'human' else 'auto' end) then return; end if;
    if p_action='resolve' and c.attention_state='resolved' and c.automation_mode='auto' then return; end if;
    if p_action='reply' and c.attention_state='in_progress' then return; end if;
    update public.conversations set
      automation_mode=case when p_action in ('resolve','resume') then 'auto' else 'human' end,
      automation_epoch=automation_epoch+1,
      attention_state=case p_action when 'pause' then 'none' when 'resume' then 'none' when 'resolve' then 'resolved' when 'reply' then 'in_progress'
        else case when c.attention_state='in_progress' then 'in_progress' else 'waiting' end end,
      attention_reason=case when p_action='complaint' then 'complaint' when p_action='flag' then 'manual'
        when p_action in ('pause','resume') then null
        -- Replying personally is not a flag: keep an existing reason, never invent one.
        when p_action='reply' then case when c.attention_state='resolved' then null else attention_reason end
        else coalesce(attention_reason,'manual') end,
      attention_message_id=case when p_action in ('pause','resume','flag','complaint') then null else attention_message_id end,
      attention_summary=case when p_action='complaint' then 'You marked this conversation as a complaint.'
        when p_action='flag' then 'You marked this conversation for personal attention.'
        when p_action in ('pause','resume') then ''
        when p_action='reply' and c.attention_state='resolved' then '' else attention_summary end,
      attention_since=case when p_action in ('pause','resume') then null when c.attention_state in ('none','resolved') then now() else coalesce(attention_since,now()) end,
      resolved_at=case when p_action='resolve' then now() else null end,
      is_complaint=case when p_action='complaint' then true else is_complaint end
      where id=c.id;
    event_name:=case p_action when 'reply' then 'reply_personally' when 'pause' then 'paused' when 'resolve' then 'resolved'
      when 'resume' then 'resumed' when 'complaint' then 'complaint' else 'flagged' end;
  end if;
  insert into public.conversation_events(tenant_id,conversation_id,actor_id,event_type) values(c.tenant_id,c.id,auth.uid(),event_name);
end; $$;
revoke all on function public.manage_conversation_attention(uuid,text,timestamptz) from public,anon;
grant execute on function public.manage_conversation_attention(uuid,text,timestamptz) to authenticated;
commit;
