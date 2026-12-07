-- Staff can send a customer a 1-5 satisfaction survey from the Inbox.
-- The survey is a WhatsApp list message, so it can be sent only inside the
-- 24-hour customer service window. It uses the manual-reply send lifecycle
-- (sending -> sent / failed / needs_review, expiry) and the same guards as a
-- staff reply: tenant membership, blacklist, open window, channel and both
-- recipient allowlists, and request idempotency. Unlike a personal reply it
-- does not pause the assistant, which thanks the customer for the rating.
-- One survey per conversation per 24 hours; a failed send can be retried.
-- The first rating the customer taps is kept. A rating of 1 or 2 flags the
-- conversation for staff without pausing the assistant.
begin;

create table public.satisfaction_surveys (
  id uuid primary key references public.manual_reply_requests(id),
  tenant_id uuid not null references public.tenants(id),
  conversation_id uuid not null,
  language text not null check (language in ('ar','en')),
  score smallint check (score between 1 and 5),
  response_provider_id text check (char_length(response_provider_id) between 1 and 200),
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (tenant_id,conversation_id) references public.conversations(tenant_id,id),
  check ((score is null)=(responded_at is null) and (score is null)=(response_provider_id is null))
);
create unique index satisfaction_surveys_response on public.satisfaction_surveys(tenant_id,response_provider_id) where response_provider_id is not null;
create index satisfaction_surveys_conversation on public.satisfaction_surveys(tenant_id,conversation_id,created_at desc);
alter table public.satisfaction_surveys enable row level security;
revoke all on public.satisfaction_surveys from public,anon,authenticated;
grant select on public.satisfaction_surveys to authenticated;
grant all on public.satisfaction_surveys to service_role;
create policy tenant_survey_read on public.satisfaction_surveys for select to authenticated using (public.is_tenant_member(tenant_id));

alter table public.conversation_events drop constraint if exists conversation_events_event_type_check;
alter table public.conversation_events add constraint conversation_events_event_type_check check(event_type in (
  'paused','resumed','manual_reply','human_requested','complaint','flagged','reply_personally','resolved',
  'complaint_removed','customer_follow_up','knowledge_gap','career_application','moderation_review','customer_resumed',
  'agent_context_reset','human_app_reply','unflagged','survey_sent','survey_answered'
));
alter table public.conversations drop constraint conversations_attention_reason_check;
alter table public.conversations add constraint conversations_attention_reason_check check(attention_reason in (
  'human_requested','complaint','manual','customer_follow_up','knowledge_gap','career_application','moderation_review','low_rating'));

create or replace function public.prepare_satisfaction_survey(p_actor uuid,p_conversation uuid,p_request uuid,p_language text,p_body text,p_phone text,p_allowed text[])
returns jsonb language plpgsql set search_path='' as $$
declare c public.conversations; ch public.whatsapp_channels; existing public.manual_reply_requests; recipient text; aliases text[]; outbound uuid;
begin
  if p_request is null or p_language is null or p_language not in ('ar','en') or p_body is null or btrim(p_body)='' or char_length(p_body)>1024 then
    raise exception 'Invalid survey'; end if;
  select * into c from public.conversations where id=p_conversation for update;
  if c.id is null or not exists(select 1 from public.tenant_memberships where tenant_id=c.tenant_id and user_id=p_actor and role in ('owner','admin','agent')) then
    raise exception 'Conversation access denied'; end if;
  select * into existing from public.manual_reply_requests where id=p_request;
  if existing.id is not null then
    if existing.tenant_id<>c.tenant_id or existing.conversation_id<>c.id or existing.actor_id<>p_actor
      or not exists(select 1 from public.satisfaction_surveys s where s.id=existing.id and s.language=p_language) then raise exception 'Request identity conflict'; end if;
    return jsonb_build_object('state',existing.state);
  end if;
  if exists(select 1 from public.customer_blacklist where tenant_id=c.tenant_id and customer_id=c.customer_id and state<>'removed') then raise exception 'Customer is blacklisted'; end if;
  if c.status<>'open' then raise exception 'Conversation is closed'; end if;
  if c.last_inbound_at<now()-interval '23 hours 55 minutes' then raise exception 'Customer service window expired'; end if;
  if exists(select 1 from public.satisfaction_surveys s join public.manual_reply_requests r on r.id=s.id
      where s.tenant_id=c.tenant_id and s.conversation_id=c.id and s.created_at>now()-interval '24 hours' and r.state<>'failed') then
    raise exception 'Survey already sent'; end if;
  select * into ch from public.whatsapp_channels where id=c.channel_id and tenant_id=c.tenant_id;
  select coalesce(c.reply_recipient,whatsapp_id) into recipient from public.customers where id=c.customer_id and tenant_id=c.tenant_id;
  select coalesce(array_agg(identifier),array[]::text[]) into aliases from public.whatsapp_identities where channel_id=ch.id and tenant_id=c.tenant_id and customer_id=c.customer_id and active;
  if recipient is null then raise exception 'Missing reply identity'; end if;
  if not public.whatsapp_channel_active(ch.id,true) or not public.whatsapp_pilot_recipient_allowed(ch.id,recipient,aliases) or ch.phone_number_id is distinct from p_phone
    or p_allowed is null or not (coalesce(recipient=any(p_allowed),false) or aliases && p_allowed) then raise exception 'Test guard rejected'; end if;
  insert into public.messages(tenant_id,conversation_id,channel_id,direction,message_type,body,delivery_status,occurred_at)
    values(c.tenant_id,c.id,ch.id,'outbound','interactive',p_body,'sending',now()) returning id into outbound;
  insert into public.manual_reply_requests(id,tenant_id,conversation_id,actor_id,outbound_id,state) values(p_request,c.tenant_id,c.id,p_actor,outbound,'sending');
  insert into public.satisfaction_surveys(id,tenant_id,conversation_id,language) values(p_request,c.tenant_id,c.id,p_language);
  insert into public.conversation_events(tenant_id,conversation_id,actor_id,event_type) values(c.tenant_id,c.id,p_actor,'survey_sent');
  return jsonb_build_object('state','new','reply',jsonb_build_object('tenant_id',ch.tenant_id,'outbound_id',outbound,'phone_number_id',ch.phone_number_id,
    'recipient',recipient,'recipient_aliases',to_jsonb(aliases),'body',p_body));
end; $$;

-- Record the rating a customer tapped. Called from the signed webhook before the
-- message itself is stored, so the assistant sees the rating when it replies.
-- The sender must be the surveyed customer on the survey's own channel. Replays
-- of the same WhatsApp message are idempotent; a later tap on an answered survey
-- is not recorded.
create or replace function public.record_survey_response(p_phone text,p_provider_id text,p_from text,p_user_id text,p_survey uuid,p_score integer)
returns boolean language plpgsql set search_path='' as $$
declare s public.satisfaction_surveys; c public.conversations; ch public.whatsapp_channels; r public.manual_reply_requests;
begin
  if p_provider_id is null or char_length(p_provider_id) not between 1 and 200 or p_score is null or p_score not between 1 and 5 or p_survey is null or p_from is null then
    raise exception 'Invalid survey response'; end if;
  select * into s from public.satisfaction_surveys where id=p_survey for update;
  if s.id is null then return false; end if;
  if s.response_provider_id is not null then return s.response_provider_id=p_provider_id; end if;
  select * into r from public.manual_reply_requests where id=s.id;
  if r.state='failed' or s.created_at<now()-interval '30 days' then return false; end if;
  select * into c from public.conversations where id=s.conversation_id and tenant_id=s.tenant_id for update;
  select * into ch from public.whatsapp_channels where id=c.channel_id and tenant_id=c.tenant_id;
  if ch.phone_number_id is distinct from p_phone then return false; end if;
  if not exists(select 1 from public.customers cu where cu.id=c.customer_id and cu.tenant_id=c.tenant_id and (cu.whatsapp_id=p_from or cu.whatsapp_id=p_user_id))
    and not exists(select 1 from public.whatsapp_identities i where i.channel_id=ch.id and i.tenant_id=c.tenant_id and i.customer_id=c.customer_id and i.active and i.identifier in (p_from,p_user_id))
    and c.reply_recipient is distinct from p_from then return false; end if;
  update public.satisfaction_surveys set score=p_score,response_provider_id=p_provider_id,responded_at=now() where id=s.id;
  insert into public.conversation_events(tenant_id,conversation_id,event_type) values(c.tenant_id,c.id,'survey_answered');
  -- A low rating is flagged for staff; the assistant stays on. An existing issue is never overwritten.
  if p_score<=2 and c.status='open' and c.attention_state in ('none','resolved') then
    update public.conversations set attention_state='waiting',attention_reason='low_rating',
      attention_summary=format('The customer rated their experience %s out of 5. Follow up to understand what went wrong.',p_score),
      attention_message_id=null,attention_since=now(),resolved_at=null where id=c.id;
  end if;
  return true;
end; $$;

revoke all on function public.prepare_satisfaction_survey(uuid,uuid,uuid,text,text,text,text[]),
  public.record_survey_response(text,text,text,text,uuid,integer) from public,anon,authenticated;
grant execute on function public.prepare_satisfaction_survey(uuid,uuid,uuid,text,text,text,text[]),
  public.record_survey_response(text,text,text,text,uuid,integer) to service_role;
commit;
