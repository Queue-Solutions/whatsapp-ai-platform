-- Answer a quick burst of customer messages once.
-- Customers often split one thought over several messages ("01116657662",
-- then "عماد"). Before, each message was answered on its own, so the
-- assistant asked for a name that had just arrived.
--
-- 1. claim_message_job takes an optional settle time: a pending message is
--    claimed only once it is that old, so the messages right after it can
--    arrive first. The older ones are then skipped as superseded, and the worker
--    answers the latest with all of them as one text. Callers that pass nothing
--    keep the old behaviour.
-- 2. supersede_message_job: just before replying, the worker checks for a newer
--    customer message that arrived while the reply was being written. If there
--    is one, this reply is dropped (nothing was sent) and the newer message is
--    answered with both texts.
-- Reactions and stickers never supersede a message: they are not answered, so
-- the question before them would be left without a reply.
begin;

drop function if exists public.claim_message_job(text);
create function public.claim_message_job(p_phone text,p_settle_ms integer default 0)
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
          and newer.direction='inbound' and newer.message_type not in ('reaction','sticker')
          and (newer.occurred_at,newer.created_at,newer.id)>(m.occurred_at,m.created_at,m.id));
  select j.id into job_id from public.message_jobs j
    join public.messages m on m.id=j.inbound_message_id
    join public.conversations c on c.id=m.conversation_id and c.tenant_id=m.tenant_id
    join public.whatsapp_channels ch on ch.id=m.channel_id
    where j.state='pending' and ch.phone_number_id=p_phone and public.whatsapp_channel_active(ch.id,true)
      -- Let a quick burst of messages arrive before answering the latest one.
      and m.created_at<=now()-make_interval(secs=>greatest(0,least(coalesce(p_settle_ms,0),15000))/1000.0)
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

create or replace function public.supersede_message_job(p_job uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
declare j public.message_jobs; m public.messages;
begin
  select * into j from public.message_jobs where id=p_job for update;
  if j.id is null or j.state<>'processing' or j.lease_token is distinct from p_lease then raise exception 'Invalid job lease'; end if;
  select * into m from public.messages where id=j.inbound_message_id and tenant_id=j.tenant_id;
  if not exists(select 1 from public.messages newer
      where newer.tenant_id=m.tenant_id and newer.conversation_id=m.conversation_id
        and newer.direction='inbound' and newer.message_type not in ('reaction','sticker')
        and (newer.occurred_at,newer.created_at,newer.id)>(m.occurred_at,m.created_at,m.id)) then
    return false;
  end if;
  update public.message_jobs set state='skipped',error_code='superseded_by_newer_inbound',leased_until=null where id=j.id;
  return true;
end; $$;

revoke all on function public.claim_message_job(text,integer),public.supersede_message_job(uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_message_job(text,integer),public.supersede_message_job(uuid,uuid) to service_role;
commit;
