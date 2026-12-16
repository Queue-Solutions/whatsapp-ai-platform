-- Show which team member wrote each "Reply personally" message.
-- Members of a business may read the author of its dashboard replies: the
-- dashboard username, or the part of the e-mail before "@" for e-mail
-- accounts. Never the full e-mail, and never anything from another business.
begin;

create or replace function public.conversation_reply_authors(p_conversation uuid)
returns table(outbound_id uuid,actor_id uuid,author text)
language plpgsql stable security definer set search_path='' as $$
declare c public.conversations;
begin
  select * into c from public.conversations where id=p_conversation;
  if c.id is null or not public.is_tenant_member(c.tenant_id) then raise exception 'Conversation access denied'; end if;
  return query
    select r.outbound_id,r.actor_id,
      case
        when u.id is null or coalesce(u.raw_user_meta_data->>'removed','')='true' or u.email like 'removed-%' then 'Former team member'
        else coalesce(nullif(btrim(u.raw_user_meta_data->>'username'),''),nullif(split_part(u.email,'@',1),''),'Team member')
      end::text
    from public.manual_reply_requests r
    left join auth.users u on u.id=r.actor_id
    where r.tenant_id=c.tenant_id and r.conversation_id=c.id;
end; $$;

revoke all on function public.conversation_reply_authors(uuid) from public,anon;
grant execute on function public.conversation_reply_authors(uuid) to authenticated,service_role;
commit;
