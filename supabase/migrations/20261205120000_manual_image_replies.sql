-- Staff can send a photo from "Reply personally".
-- Text and image replies share one guarded preparation path: tenant
-- membership, paused assistant, open 24-hour window, blacklist, both
-- recipient allowlists and request idempotency apply to both. The Meta media
-- id of an uploaded photo is attached only to a reply that is still sending.
begin;

create or replace function public.prepare_manual_message(p_actor uuid,p_conversation uuid,p_request uuid,p_type text,p_body text,p_phone text,p_allowed text[])
returns jsonb language plpgsql set search_path='' as $$
declare c public.conversations; ch public.whatsapp_channels; existing public.manual_reply_requests; recipient text; aliases text[]; outbound uuid; v_body text;
begin
  if p_request is null or p_type is null or p_type not in ('text','image') then raise exception 'Invalid reply'; end if;
  v_body:=nullif(btrim(coalesce(p_body,'')),'');
  if p_type='text' and (v_body is null or char_length(v_body)>4096) then raise exception 'Invalid reply'; end if;
  if p_type='image' and v_body is not null and char_length(v_body)>1024 then raise exception 'Invalid reply'; end if;
  if p_type='text' then v_body:=p_body; end if;
  select * into c from public.conversations where id=p_conversation for update;
  if c.id is null or not exists(select 1 from public.tenant_memberships where tenant_id=c.tenant_id and user_id=p_actor and role in ('owner','admin','agent')) then raise exception 'Conversation access denied'; end if;
  select * into existing from public.manual_reply_requests where id=p_request;
  if existing.id is not null then
    if existing.tenant_id<>c.tenant_id or existing.conversation_id<>c.id or existing.actor_id<>p_actor or
      not exists(select 1 from public.messages m where m.id=existing.outbound_id and m.message_type=p_type and m.body is not distinct from v_body) then raise exception 'Request identity conflict'; end if;
    return jsonb_build_object('state',existing.state);
  end if;
  if exists(select 1 from public.customer_blacklist where tenant_id=c.tenant_id and customer_id=c.customer_id and state<>'removed') then raise exception 'Customer is blacklisted'; end if;
  select * into ch from public.whatsapp_channels where id=c.channel_id and tenant_id=c.tenant_id;
  select coalesce(c.reply_recipient,whatsapp_id) into recipient from public.customers where id=c.customer_id and tenant_id=c.tenant_id;
  select coalesce(array_agg(identifier),array[]::text[]) into aliases from public.whatsapp_identities where channel_id=ch.id and tenant_id=c.tenant_id and customer_id=c.customer_id and active;
  if recipient is null then raise exception 'Missing reply identity'; end if;
  if c.automation_mode<>'human' or c.status<>'open' or c.attention_state='resolved' then raise exception 'Pause the assistant before replying'; end if;
  if c.last_inbound_at<now()-interval '23 hours 55 minutes' then raise exception 'Customer service window expired'; end if;
  if not public.whatsapp_channel_active(ch.id,true) or not public.whatsapp_pilot_recipient_allowed(ch.id,recipient,aliases) or ch.phone_number_id is distinct from p_phone
    or p_allowed is null or not (coalesce(recipient=any(p_allowed),false) or aliases && p_allowed) then raise exception 'Test guard rejected'; end if;
  update public.conversations set attention_state='in_progress',attention_since=coalesce(attention_since,now()) where id=c.id;
  insert into public.messages(tenant_id,conversation_id,channel_id,direction,message_type,body,delivery_status,occurred_at)
    values(c.tenant_id,c.id,ch.id,'outbound',p_type,v_body,'sending',now()) returning id into outbound;
  insert into public.manual_reply_requests(id,tenant_id,conversation_id,actor_id,outbound_id,state)
    values(p_request,c.tenant_id,c.id,p_actor,outbound,'sending');
  insert into public.conversation_events(tenant_id,conversation_id,actor_id,event_type) values(c.tenant_id,c.id,p_actor,'manual_reply');
  return jsonb_build_object('state','new','reply',jsonb_build_object('tenant_id',ch.tenant_id,'outbound_id',outbound,'phone_number_id',ch.phone_number_id,'recipient',recipient,'recipient_aliases',to_jsonb(aliases),'body',coalesce(v_body,'')));
end; $$;

create or replace function public.prepare_manual_reply(p_actor uuid,p_conversation uuid,p_request uuid,p_body text,p_phone text,p_allowed text[])
returns jsonb language sql set search_path='' as $$
  select public.prepare_manual_message(p_actor,p_conversation,p_request,'text',p_body,p_phone,p_allowed);
$$;

create or replace function public.prepare_manual_image_reply(p_actor uuid,p_conversation uuid,p_request uuid,p_caption text,p_phone text,p_allowed text[])
returns jsonb language sql set search_path='' as $$
  select public.prepare_manual_message(p_actor,p_conversation,p_request,'image',p_caption,p_phone,p_allowed);
$$;

-- Record the uploaded photo's Meta media id so the inbox can show it.
create or replace function public.attach_manual_reply_media(p_request uuid,p_media text)
returns void language plpgsql set search_path='' as $$
declare r public.manual_reply_requests;
begin
  if p_media is null or p_media!~'^[0-9]{1,100}$' then raise exception 'Invalid media'; end if;
  select * into r from public.manual_reply_requests where id=p_request for update;
  if r.id is null or r.state<>'sending' then raise exception 'Reply is not sending'; end if;
  update public.messages set media_id=p_media where id=r.outbound_id and tenant_id=r.tenant_id and message_type='image' and media_id is null;
  if not found then raise exception 'Reply is not an image'; end if;
end; $$;

revoke all on function public.prepare_manual_message(uuid,uuid,uuid,text,text,text,text[]),public.prepare_manual_reply(uuid,uuid,uuid,text,text,text[]),
  public.prepare_manual_image_reply(uuid,uuid,uuid,text,text,text[]),public.attach_manual_reply_media(uuid,text) from public,anon,authenticated;
grant execute on function public.prepare_manual_message(uuid,uuid,uuid,text,text,text,text[]),public.prepare_manual_reply(uuid,uuid,uuid,text,text,text[]),
  public.prepare_manual_image_reply(uuid,uuid,uuid,text,text,text[]),public.attach_manual_reply_media(uuid,text) to service_role;
commit;
