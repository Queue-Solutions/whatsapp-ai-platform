-- Copy customer requests into the business's Microsoft List.
-- When the assistant has collected a customer's name and mobile for a personal
-- follow-up (callback, complaint, unanswered question or job application), one
-- row is queued here in the same transaction. The worker then adds it to the
-- list through Microsoft Graph. The queue is durable: a row is created once per
-- request, a definite failure is retried with backoff, and a send whose outcome
-- is unknown is kept for review instead of being repeated (which could create a
-- duplicate list item). Exporting is off until it is enabled per tenant.
-- Only the service role can read or change the settings and the queue.
begin;

create table public.list_export_settings (
  tenant_id uuid primary key references public.tenants(id),
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.list_export_settings enable row level security;
revoke all on public.list_export_settings from public,anon,authenticated;
grant all on public.list_export_settings to service_role;

create table public.list_exports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  conversation_id uuid not null,
  source_key text not null check (char_length(source_key) between 1 and 300),
  kind text not null check (kind in ('callback','complaint','unanswered_question','job_application')),
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  mobile text not null check (mobile ~ '^[1-9][0-9]{6,14}$'),
  details text not null default '' check (char_length(details) <= 1000),
  requested_at timestamptz not null default now(),
  state text not null default 'pending' check (state in ('pending','sending','sent','failed','needs_review')),
  attempts integer not null default 0 check (attempts between 0 and 20),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  leased_until timestamptz,
  item_id text check (char_length(item_id) between 1 and 100),
  error_code text check (char_length(error_code) <= 120),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (tenant_id,source_key),
  foreign key (tenant_id,conversation_id) references public.conversations(tenant_id,id),
  check (state<>'sent' or item_id is not null),
  check (state<>'sending' or (lease_token is not null and leased_until is not null))
);
create index list_exports_due on public.list_exports(tenant_id,next_attempt_at) where state in ('pending','sending');
alter table public.list_exports enable row level security;
revoke all on public.list_exports from public,anon,authenticated;
grant all on public.list_exports to service_role;

-- Queue one row when a follow-up becomes ready (name and mobile collected).
-- Security definer: whoever completes the follow-up, only this trigger writes the queue.
create or replace function public.queue_list_export() returns trigger language plpgsql security definer set search_path='' as $$
declare kind text;
begin
  if new.followup_state<>'ready' or old.followup_state='ready' then return new; end if;
  if not exists(select 1 from public.list_export_settings where tenant_id=new.tenant_id and enabled) then return new; end if;
  kind:=case when new.followup_purpose='career' then 'job_application' when new.attention_reason='complaint' or new.is_complaint then 'complaint'
    when new.attention_reason='knowledge_gap' then 'unanswered_question' else 'callback' end;
  insert into public.list_exports(tenant_id,conversation_id,source_key,kind,customer_name,mobile,details)
    values(new.tenant_id,new.id,'followup:'||new.id||':'||coalesce(new.attention_since,now())::text,kind,
      left(btrim(new.followup_name),100),new.followup_phone,
      left(concat_ws(' · ',nullif(btrim(new.attention_summary),''),case when new.followup_role is not null then 'Role: '||new.followup_role end),1000))
    on conflict (tenant_id,source_key) do nothing;
  return new;
end; $$;
create trigger conversations_queue_list_export after update of followup_state on public.conversations
  for each row execute function public.queue_list_export();

-- Claim the next due row for one tenant under a short lease. A lease that ran
-- out while sending means the outcome is unknown: keep it for review.
create or replace function public.claim_list_export(p_tenant uuid)
returns setof public.list_exports language plpgsql set search_path='' as $$
declare picked uuid;
begin
  if p_tenant is null then raise exception 'Invalid tenant'; end if;
  update public.list_exports set state='needs_review',error_code='export_lease_expired',lease_token=null,leased_until=null,completed_at=now()
    where tenant_id=p_tenant and state='sending' and leased_until<now();
  select id into picked from public.list_exports where tenant_id=p_tenant and state='pending' and next_attempt_at<=now()
    order by next_attempt_at,created_at limit 1 for update skip locked;
  if picked is null then return; end if;
  return query update public.list_exports set state='sending',attempts=attempts+1,lease_token=gen_random_uuid(),leased_until=now()+interval '2 minutes'
    where id=picked returning *;
end; $$;

-- Settle a claimed row. 'retry' is only for failures that wrote nothing.
create or replace function public.finish_list_export(p_id uuid,p_lease uuid,p_state text,p_item text,p_error text)
returns void language plpgsql set search_path='' as $$
declare e public.list_exports;
begin
  if p_state is null or p_state not in ('sent','retry','failed','needs_review') or (p_state='sent' and (p_item is null or char_length(p_item) not between 1 and 100))
    or char_length(p_error)>120 then raise exception 'Invalid export result'; end if;
  select * into e from public.list_exports where id=p_id for update;
  if e.id is null or e.state<>'sending' or e.lease_token is distinct from p_lease then raise exception 'Invalid export lease'; end if;
  if p_state='retry' and e.attempts<8 then
    update public.list_exports set state='pending',lease_token=null,leased_until=null,error_code=p_error,
      next_attempt_at=now()+least(interval '6 hours',interval '1 minute'*power(2,e.attempts)) where id=e.id;
  else
    update public.list_exports set state=case when p_state='retry' then 'failed' else p_state end,lease_token=null,leased_until=null,
      item_id=case when p_state='sent' then p_item end,error_code=p_error,completed_at=now() where id=e.id;
  end if;
end; $$;

revoke all on function public.queue_list_export(),public.claim_list_export(uuid),public.finish_list_export(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.claim_list_export(uuid),public.finish_list_export(uuid,uuid,text,text,text) to service_role;
commit;
