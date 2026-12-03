begin;

-- "Assistant on" (every chat) for a pilot channel. It is LOCKED: nothing in
-- this migration unlocks it. Until the owner records go-live approval with
--   update public.whatsapp_pilot_authorizations set all_chats_approved_at=now() where channel_id='<pilot channel id>';
-- the dashboard cannot select it, the channel cannot store it, and every
-- intake, claim and send guard keeps requiring an approved recipient.
-- Clearing all_chats_approved_at re-locks it and switches the channel off.
alter table public.whatsapp_pilot_authorizations add column all_chats_approved_at timestamptz;

create function public.whatsapp_pilot_all_chats_unlocked(p_channel uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from public.whatsapp_channels ch join public.whatsapp_pilot_authorizations p
    on p.channel_id=ch.id and p.tenant_id=ch.tenant_id
    where ch.id=p_channel and ch.mode='pilot' and p.approved_at is not null and p.receiving_enabled
      and p.all_chats_approved_at is not null);
$$;
-- True only while the lock is open AND the dashboard has chosen Assistant on.
create function public.whatsapp_pilot_all_chats(p_channel uuid)
returns boolean language sql stable set search_path='' as $$
  select public.whatsapp_pilot_all_chats_unlocked(p_channel)
    and exists(select 1 from public.whatsapp_channels where id=p_channel and assistant_scope='all');
$$;
revoke all on function public.whatsapp_pilot_all_chats_unlocked(uuid),public.whatsapp_pilot_all_chats(uuid) from public,anon,authenticated;
grant execute on function public.whatsapp_pilot_all_chats_unlocked(uuid),public.whatsapp_pilot_all_chats(uuid) to service_role;

-- Dashboard members may see whether the option is unlocked, nothing more.
create function public.assistant_all_chats_unlocked(p_channel uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.whatsapp_channels ch where ch.id=p_channel and public.is_tenant_member(ch.tenant_id)
    and (ch.mode<>'pilot' or public.whatsapp_pilot_all_chats_unlocked(ch.id)));
$$;
revoke all on function public.assistant_all_chats_unlocked(uuid) from public,anon;
grant execute on function public.assistant_all_chats_unlocked(uuid) to authenticated,service_role;

-- Replace the static off/selected constraint with the same rule plus the lock.
alter table public.whatsapp_channels drop constraint whatsapp_pilot_scope_check;
create function public.enforce_pilot_assistant_scope() returns trigger language plpgsql set search_path='' as $$
begin
  if new.mode='pilot' and new.assistant_scope='all' and not public.whatsapp_pilot_all_chats_unlocked(new.id) then
    raise exception 'whatsapp_pilot_scope_check: Assistant on is locked for this pilot';
  end if;
  return new;
end; $$;
create trigger enforce_pilot_assistant_scope before update of assistant_scope,mode on public.whatsapp_channels
  for each row execute function public.enforce_pilot_assistant_scope();
revoke all on function public.enforce_pilot_assistant_scope() from public,anon,authenticated;

-- Re-locking turns an active Assistant on off and drops queued automatic work.
create function public.relock_pilot_all_chats() returns trigger language plpgsql set search_path='' as $$
begin
  if old.all_chats_approved_at is not null and new.all_chats_approved_at is null
    and exists(select 1 from public.whatsapp_channels where id=new.channel_id and assistant_scope='all') then
    new.sending_enabled:=false;
    update public.whatsapp_channels set assistant_scope='off' where id=new.channel_id;
    update public.conversations set automation_epoch=automation_epoch+1 where channel_id=new.channel_id and status='open';
    update public.message_jobs j set state='skipped',error_code='assistant_availability_changed',leased_until=null
      from public.messages m where j.inbound_message_id=m.id and m.channel_id=new.channel_id and j.state='pending';
  end if;
  return new;
end; $$;
create trigger relock_pilot_all_chats before update of all_chats_approved_at on public.whatsapp_pilot_authorizations
  for each row execute function public.relock_pilot_all_chats();
revoke all on function public.relock_pilot_all_chats() from public,anon,authenticated;

create or replace function public.whatsapp_pilot_recipient_allowed(p_channel uuid,p_identifier text,p_aliases text[] default array[]::text[])
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from public.whatsapp_channels ch where ch.id=p_channel and (
    ch.mode='test' or (ch.mode='pilot' and exists(select 1 from public.whatsapp_pilot_authorizations p
      where p.channel_id=ch.id and p.tenant_id=ch.tenant_id and p.approved_at is not null and p.receiving_enabled)
      and (public.whatsapp_pilot_all_chats(ch.id) or exists(select 1 from public.assistant_approved_recipients a where a.channel_id=ch.id and a.tenant_id=ch.tenant_id
            and a.recipient=public.normalize_egypt_mobile(p_identifier))
        or exists(select 1 from public.whatsapp_identities i join public.whatsapp_identities linked
              on linked.channel_id=i.channel_id and linked.tenant_id=i.tenant_id and linked.customer_id=i.customer_id and linked.active
            join public.assistant_approved_recipients a on a.channel_id=linked.channel_id and a.tenant_id=linked.tenant_id
              and a.recipient=public.normalize_egypt_mobile(linked.identifier)
            where i.channel_id=ch.id and i.tenant_id=ch.tenant_id and i.active
              and (i.identifier=p_identifier or i.identifier=any(p_aliases)))))));
$$;

create or replace function public.claim_message_job(p_phone text)
returns setof public.message_jobs language plpgsql set search_path='' as $$
declare job_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('claim:' || p_phone,0));
  update public.message_jobs j set state='needs_review',error_code='send_lease_expired'
    from public.messages m,public.whatsapp_channels ch
    where j.inbound_message_id=m.id and m.channel_id=ch.id and ch.phone_number_id=p_phone
      and j.state='sending' and j.leased_until < now();
  update public.messages m set delivery_status='needs_review'
    from public.message_jobs j,public.messages inbound,public.whatsapp_channels ch
    where m.reply_to_message_id=j.inbound_message_id and j.inbound_message_id=inbound.id
      and inbound.channel_id=ch.id and ch.phone_number_id=p_phone and j.state='needs_review' and m.delivery_status='sending';
  update public.message_jobs j set state=case when attempts>=3 then 'failed' else 'pending' end,error_code='processing_lease_expired'
    from public.messages m,public.whatsapp_channels ch
    where j.inbound_message_id=m.id and m.channel_id=ch.id and ch.phone_number_id=p_phone
      and j.state='processing' and j.leased_until < now();
  update public.message_jobs j set state='skipped',error_code='assistant_availability_disabled'
    from public.messages m,public.conversations c,public.whatsapp_channels ch
    where j.inbound_message_id=m.id and m.conversation_id=c.id and m.channel_id=ch.id
      and ch.phone_number_id=p_phone and j.state='pending'
      and (ch.assistant_scope='off' or (ch.assistant_scope='selected' and not exists(
        select 1 from public.assistant_selected_conversations s
          where s.tenant_id=ch.tenant_id and s.channel_id=ch.id and s.conversation_id=c.id)));
  update public.message_jobs j set state='skipped',error_code='superseded_by_newer_inbound'
    from public.messages m,public.whatsapp_channels ch
    where j.inbound_message_id=m.id and m.channel_id=ch.id and ch.phone_number_id=p_phone and j.state='pending'
      and exists(select 1 from public.messages newer
        where newer.tenant_id=m.tenant_id and newer.conversation_id=m.conversation_id
          and newer.direction='inbound'
          and (newer.occurred_at,newer.created_at,newer.id)>(m.occurred_at,m.created_at,m.id));
  select j.id into job_id from public.message_jobs j
    join public.messages m on m.id=j.inbound_message_id
    join public.conversations c on c.id=m.conversation_id and c.tenant_id=m.tenant_id
    join public.whatsapp_channels ch on ch.id=m.channel_id
    where j.state='pending' and ch.phone_number_id=p_phone and public.whatsapp_channel_active(ch.id,true)
      and (ch.mode='test' or ch.assistant_scope='selected' or public.whatsapp_pilot_all_chats(ch.id))
      and public.whatsapp_pilot_recipient_allowed(ch.id,c.reply_recipient)
      and (ch.assistant_scope='all' or (ch.assistant_scope='selected' and exists(
        select 1 from public.assistant_selected_conversations s
          where s.tenant_id=ch.tenant_id and s.channel_id=ch.id and s.conversation_id=c.id)))
      and not exists(select 1 from public.message_jobs active join public.messages am on am.id=active.inbound_message_id
        where am.conversation_id=m.conversation_id and active.state in ('processing','sending'))
    order by m.occurred_at,m.created_at,m.id for update of j skip locked limit 1;
  return query update public.message_jobs set state='processing',attempts=attempts+1,
    lease_token=gen_random_uuid(),leased_until=now()+interval '2 minutes' where id=job_id returning *;
end; $$;

create or replace function public.prepare_message_reply(p_job uuid,p_lease uuid,p_body text)
returns jsonb language plpgsql set search_path='' as $$
declare j public.message_jobs;m public.messages;c public.conversations;ch public.whatsapp_channels;recipient text;aliases text[];outbound uuid;availability_denied boolean;superseded boolean;
begin
  select * into j from public.message_jobs where id=p_job for update;
  if j.id is null or j.state<>'processing' or j.lease_token is distinct from p_lease or j.leased_until<now() then raise exception 'Invalid job lease';end if;
  select * into m from public.messages where id=j.inbound_message_id;select * into c from public.conversations where id=m.conversation_id for update;select * into ch from public.whatsapp_channels where id=m.channel_id;
  availability_denied:=ch.assistant_scope='off' or(ch.assistant_scope='selected' and not exists(select 1 from public.assistant_selected_conversations s where s.tenant_id=ch.tenant_id and s.channel_id=ch.id and s.conversation_id=c.id));
  superseded:=exists(select 1 from public.messages newer where newer.tenant_id=m.tenant_id and newer.conversation_id=m.conversation_id and newer.direction='inbound' and(newer.occurred_at,newer.created_at,newer.id)>(m.occurred_at,m.created_at,m.id));
  if superseded then update public.message_jobs set state='skipped',error_code='superseded_by_newer_inbound',leased_until=null where id=p_job;return null;end if;
  if m.moderation_state not in('legacy','clear') or exists(select 1 from public.customer_blacklist where tenant_id=c.tenant_id and customer_id=c.customer_id and state<>'removed') or j.automation_epoch<>c.automation_epoch or c.automation_mode='human' or c.status<>'open' or not public.whatsapp_channel_active(ch.id,true) or(ch.mode='pilot' and ch.assistant_scope<>'selected' and not public.whatsapp_pilot_all_chats(ch.id)) or availability_denied or c.last_inbound_at<now()-interval '23 hours 55 minutes' then
    update public.message_jobs set state='skipped',error_code=case when availability_denied then'assistant_availability_disabled'else'handoff_closed_disabled_or_window_expired'end where id=p_job;return null;end if;
  if p_body is null or char_length(p_body)=0 or char_length(p_body)>4096 then raise exception 'Invalid reply body';end if;
  select coalesce(c.reply_recipient,whatsapp_id) into recipient from public.customers where id=c.customer_id and tenant_id=c.tenant_id;
  select coalesce(array_agg(identifier),array[]::text[]) into aliases from public.whatsapp_identities where channel_id=ch.id and tenant_id=c.tenant_id and customer_id=c.customer_id and active;
  if recipient is null then raise exception 'Missing reply identity';end if;
  if not public.whatsapp_pilot_recipient_allowed(ch.id,recipient,aliases) then update public.message_jobs set state='skipped',error_code='pilot_recipient_denied' where id=p_job;return null;end if;
  insert into public.messages(tenant_id,conversation_id,channel_id,direction,message_type,body,reply_to_message_id,delivery_status,occurred_at)
    values(m.tenant_id,m.conversation_id,m.channel_id,'outbound','text',p_body,m.id,'sending',now()) returning id into outbound;
  update public.message_jobs set state='sending',leased_until=now()+interval '2 minutes' where id=p_job;
  return jsonb_build_object('tenant_id',ch.tenant_id,'outbound_id',outbound,'phone_number_id',ch.phone_number_id,'recipient',recipient,'recipient_aliases',to_jsonb(aliases),'authorization_scope','approved_recipient','body',p_body);
end; $$;

create or replace function public.set_assistant_availability(p_channel uuid,p_scope text,p_selected uuid[] default array[]::uuid[])
returns void language plpgsql security definer set search_path='' as $$
declare
  ch public.whatsapp_channels;chosen uuid[];approved uuid[];combined uuid[];previous uuid[];
  invalid_selection boolean;approval_count integer;pilot_sending boolean;pilot_receiving boolean;pilot_approved boolean;pilot_all boolean;
begin
  if p_channel is null or p_scope is null or p_scope not in ('all','off','selected') or p_selected is null then raise exception 'Invalid assistant availability';end if;
  select * into ch from public.whatsapp_channels where id=p_channel and public.is_tenant_member(tenant_id) for update;
  if ch.id is null then raise exception 'Channel access denied';end if;
  select coalesce(array_agg(value order by value),array[]::uuid[]) into chosen from(select distinct unnest(p_selected)value)s;
  select coalesce(array_agg(conversation_id order by conversation_id) filter(where conversation_id is not null),array[]::uuid[]),count(*)
    into approved,approval_count from public.assistant_approved_recipients where tenant_id=ch.tenant_id and channel_id=ch.id;
  select coalesce(array_agg(value order by value),array[]::uuid[]) into combined from(select distinct unnest(chosen||approved)value)s;
  if p_scope='selected' and cardinality(combined)=0 and approval_count=0 then raise exception 'Approve at least one recipient';end if;
  select exists(select 1 from unnest(combined)s(conversation_id) left join public.conversations c
    on c.id=s.conversation_id and c.tenant_id=ch.tenant_id and c.channel_id=ch.id and c.status='open' where c.id is null) into invalid_selection;
  if invalid_selection then raise exception 'Invalid conversation selection';end if;
  select coalesce(array_agg(conversation_id order by conversation_id),array[]::uuid[]) into previous from public.assistant_selected_conversations where tenant_id=ch.tenant_id and channel_id=ch.id;
  if ch.mode='pilot' then
    select sending_enabled,receiving_enabled,approved_at is not null,all_chats_approved_at is not null into pilot_sending,pilot_receiving,pilot_approved,pilot_all
      from public.whatsapp_pilot_authorizations where tenant_id=ch.tenant_id and channel_id=ch.id for update;
    if not found or (p_scope in ('selected','all') and (not pilot_receiving or not pilot_approved)) then raise exception 'Pilot authorization unavailable';end if;
    if p_scope='all' and not pilot_all then raise exception 'Assistant on is locked for this pilot';end if;
  end if;
  if ch.assistant_scope=p_scope and previous=combined and (ch.mode<>'pilot' or pilot_sending=(p_scope in ('selected','all'))) then return;end if;
  delete from public.assistant_selected_conversations where tenant_id=ch.tenant_id and channel_id=ch.id and not(conversation_id=any(combined));
  insert into public.assistant_selected_conversations(tenant_id,channel_id,conversation_id,selected_by)
    select ch.tenant_id,ch.id,s.conversation_id,auth.uid() from unnest(combined)s(conversation_id) on conflict(channel_id,conversation_id) do nothing;
  update public.whatsapp_channels set assistant_scope=p_scope where id=ch.id;
  update public.conversations set automation_epoch=automation_epoch+1 where tenant_id=ch.tenant_id and channel_id=ch.id and status='open';
  update public.message_jobs j set state='skipped',error_code='assistant_availability_changed' from public.messages m
    where j.inbound_message_id=m.id and j.tenant_id=ch.tenant_id and m.channel_id=ch.id and j.state='pending';
  if ch.mode='pilot' then
    update public.whatsapp_pilot_authorizations set sending_enabled=(p_scope in ('selected','all'))
      where tenant_id=ch.tenant_id and channel_id=ch.id and sending_enabled is distinct from (p_scope in ('selected','all'));
  end if;
  insert into public.assistant_availability_events(tenant_id,channel_id,actor_id,previous_scope,new_scope,selected_count)
    values(ch.tenant_id,ch.id,auth.uid(),ch.assistant_scope,p_scope,cardinality(combined));
end; $$;

-- Only a link/recipient change invalidates queued work, not a name edit.
create or replace function public.invalidate_approved_recipient_work() returns trigger language plpgsql set search_path='' as $$
declare target_channel uuid;target_conversation uuid;
begin
  target_channel:=case when tg_op='DELETE' then old.channel_id else new.channel_id end;
  target_conversation:=case when tg_op='DELETE' then old.conversation_id else new.conversation_id end;
  if tg_op='UPDATE' and new.channel_id<>old.channel_id then raise exception 'Recipient channel is immutable'; end if;
  -- Renaming a tester changes nothing about who may receive replies; keep in-flight work.
  if tg_op='UPDATE' and new.conversation_id is not distinct from old.conversation_id and new.recipient=old.recipient then return new; end if;
  if target_conversation is not null then
    update public.conversations set automation_epoch=automation_epoch+1 where id=target_conversation;
    update public.message_jobs j set state='skipped',error_code='assistant_recipient_approval_changed',leased_until=null
      from public.messages m where j.inbound_message_id=m.id and m.conversation_id=target_conversation and j.state in ('pending','processing');
  end if;
  if tg_op='DELETE' and old.conversation_id is not null then
    delete from public.assistant_selected_conversations where channel_id=old.channel_id and conversation_id=old.conversation_id;
  elsif tg_op<>'DELETE' and new.conversation_id is not null then
    insert into public.assistant_selected_conversations(tenant_id,channel_id,conversation_id,selected_by)
      values(new.tenant_id,new.channel_id,new.conversation_id,coalesce(new.approved_by,(select user_id from public.tenant_memberships where tenant_id=new.tenant_id order by user_id limit 1)))
      on conflict(channel_id,conversation_id) do nothing;
  end if;
  return case when tg_op='DELETE' then old else new end;
end; $$;

commit;
