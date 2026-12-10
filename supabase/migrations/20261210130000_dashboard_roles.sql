-- Dashboard roles. Owners and admins see the whole dashboard. Agents (the
-- business's representatives) work only in the Inbox and the Blacklist, so
-- the database refuses them analytics, AI recommendations, assistant-wide
-- availability and anything else reserved for administrators.
begin;

-- Rewrite one access check inside an existing function without copying its
-- body, and fail loudly if that check is no longer where it is expected.
create function pg_temp.retarget_access(p_function regprocedure,p_from text,p_to text) returns void language plpgsql as $$
declare definition text:=pg_get_functiondef(p_function);
begin
  if position(p_from in definition)=0 then raise exception 'Access check not found in %',p_function; end if;
  execute replace(definition,p_from,p_to);
end; $$;

select pg_temp.retarget_access('public.get_chat_analytics(uuid,timestamptz,timestamptz,text)',
  'public.is_tenant_member(p_tenant) then raise exception ''Analytics access denied''',
  'public.is_tenant_member(p_tenant,array[''owner'',''admin'']) then raise exception ''Analytics access denied''');
select pg_temp.retarget_access('public.get_ai_recommendations(uuid)',
  'public.is_tenant_member(p_tenant) then raise exception ''Recommendation access denied''',
  'public.is_tenant_member(p_tenant,array[''owner'',''admin'']) then raise exception ''Recommendation access denied''');
-- Switching the assistant on or off affects every customer: administrators only.
select pg_temp.retarget_access('public.set_assistant_availability(uuid,text,uuid[])',
  'where id=p_channel and public.is_tenant_member(tenant_id) for update',
  'where id=p_channel and public.is_tenant_member(tenant_id,array[''owner'',''admin'']) for update');
-- Representatives review the Blacklist as part of their daily work.
select pg_temp.retarget_access('public.review_blacklist(uuid,uuid,text,integer)',
  'public.is_tenant_member(p_tenant,array[''owner'',''admin'']) then raise exception ''Blacklist access denied''',
  'public.is_tenant_member(p_tenant,array[''owner'',''admin'',''agent'']) then raise exception ''Blacklist access denied''');

-- Analytics rows are administrator data too.
alter policy tenant_insights_read on public.message_insights
  using(public.is_tenant_member(tenant_id,array['owner','admin']));
alter policy tenant_recommendation_reset_read on public.ai_recommendation_resets
  using(public.is_tenant_member(tenant_id,array['owner','admin']));

commit;
