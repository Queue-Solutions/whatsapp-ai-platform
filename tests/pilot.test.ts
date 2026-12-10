import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';
import {createHmac} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import {readPilotConnection,readPilotVerifyToken,connectionForChannel,pilotConfigurationFailureCode,type WhatsAppConnection} from '../src/config/whatsapp-connections';
import {MetaMessageSender,ConfiguredMetaMessageSender} from '../src/modules/whatsapp/sender';
import {SupabaseMessagingRepository} from '../src/modules/messaging/supabase-repository';
import {receiveWebhook} from '../src/modules/whatsapp/webhook';
import {availabilityChannel} from '../src/modules/admin/inbox';
import {normalizeEgyptianMobile,sameEgyptianMobile} from '../src/modules/whatsapp/identity';
import type {MessagingRepository,PreparedReply} from '../src/modules/messaging/types';

const tenant='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',viewer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const phone='201000000001',second='201000000002',secret='synthetic-secret-value-for-unit-tests';
const pilot:WhatsAppConnection={mode:'pilot',tenantId:tenant,appId:'123',phoneNumberId:'9100',appSecret:secret,verifyToken:secret,accessToken:secret,graphVersion:'v24.0',recipients:[phone],sendEnabled:true};
const source={WHATSAPP_PILOT_ENABLED:'true',WHATSAPP_PILOT_TENANT_ID:tenant,WHATSAPP_PILOT_APP_ID:'123',WHATSAPP_PILOT_PHONE_NUMBER_ID:'9100',WHATSAPP_PILOT_APP_SECRET:secret,WHATSAPP_PILOT_VERIFY_TOKEN:secret,WHATSAPP_PILOT_ACCESS_TOKEN:secret,WHATSAPP_PILOT_GRAPH_API_VERSION:'v24.0'};

describe('isolated pilot transport',()=>{
 it('canonicalizes every supported Egyptian mobile spelling to one WhatsApp identity',()=>{
  for(const value of ['01000000001','+20 100 000 0001','00201000000001','201000000001','١٠٠٠٠٠٠٠٠١'])expect(normalizeEgyptianMobile(value)).toBe(phone);
  expect(sameEgyptianMobile('01000000001','+201000000001')).toBe(true);
  for(const value of ['010123','+971501234567','201300000001','not a phone'])expect(normalizeEgyptianMobile(value)).toBeNull();
 });
 it('requires explicit configuration and defaults sends off without leaking values in errors',()=>{
  expect(readPilotConnection({})).toBeNull();
  expect(readPilotVerifyToken(source)).toBe(secret);
  expect(readPilotVerifyToken({...source,WHATSAPP_PILOT_ENABLED:'false'})).toBe(secret);
  expect(()=>readPilotVerifyToken({WHATSAPP_PILOT_VERIFY_TOKEN:'short'})).toThrow('WHATSAPP_PILOT_VERIFY_TOKEN');
  expect(readPilotConnection(source)).toMatchObject({sendEnabled:false,mode:'pilot',tenantId:tenant});
  expect(()=>readPilotConnection({...source,WHATSAPP_PILOT_TENANT_ID:'bad-'+secret})).toThrow('WHATSAPP_PILOT_TENANT_ID');
  try{readPilotConnection({...source,WHATSAPP_PILOT_APP_SECRET:'private'});}catch(e){expect(String(e)).not.toContain('private');}
  expect(pilotConfigurationFailureCode(new Error('Invalid configuration: WHATSAPP_PILOT_APP_SECRET, WHATSAPP_PILOT_ACCESS_TOKEN'))).toBe('WHATSAPP_PILOT_APP_SECRET+WHATSAPP_PILOT_ACCESS_TOKEN');
  expect(pilotConfigurationFailureCode(new Error('private secret value'))).toBe('runtime_initialization_failed');
  expect(connectionForChannel([pilot],{tenant_id:other,phone_number_id:'9100',mode:'pilot'})).toBeNull();
  expect(connectionForChannel([pilot],{tenant_id:tenant,phone_number_id:'9100',mode:'test'})).toBeNull();
 });
 it('never sends through a disabled, mismatched or unapproved channel and retains unknown outcomes',async()=>{
  const fetcher=vi.fn().mockResolvedValue(Response.json({messages:[{id:'synthetic-outbound'}]}));
  const reply:PreparedReply={tenant_id:tenant,outbound_id:'out',phone_number_id:'9100',recipient:phone,authorization_scope:'approved_recipient',body:'Synthetic reply'};
  const authorize=vi.fn(async(candidate:PreparedReply)=>candidate.recipient===phone);
  await expect(new MetaMessageSender({...pilot,sendEnabled:false},fetcher,authorize).send(reply)).rejects.toMatchObject({ambiguous:false,code:'pilot_guard_rejected'});
  for(const invalid of [{...reply,tenant_id:other},{...reply,tenant_id:undefined},{...reply,recipient:second},{...reply,phone_number_id:'9001'},{...reply,authorization_scope:undefined}]){
   await expect(new MetaMessageSender(pilot,fetcher,authorize).send(invalid)).rejects.toMatchObject({ambiguous:false});
  }
  expect(fetcher).not.toHaveBeenCalled();
  await new ConfiguredMetaMessageSender([pilot],fetcher,async(_connection,candidate)=>authorize(candidate)).send(reply);
  expect(fetcher.mock.calls[0][0]).toBe('https://graph.facebook.com/v24.0/9100/messages');
  await expect(new MetaMessageSender(pilot,vi.fn().mockRejectedValue(new Error('Synthetic timeout')),authorize).send(reply)).rejects.toMatchObject({ambiguous:true,code:'network_outcome_unknown'});
 });
 it('rejects a wrong database tenant before privileged ingestion or job updates',async()=>{
  const rpc=vi.fn(),query={select:()=>query,eq:()=>query,single:async()=>({data:{tenant_id:other,mode:'pilot'}})};
  const db={from:()=>query,rpc} as unknown as SupabaseClient;
  const repo=new SupabaseMessagingRepository(db,'9100',pilot);
  await expect(repo.ingest({phoneNumberId:'9100',from:phone,providerMessageId:'in',occurredAt:new Date().toISOString(),type:'text',text:'Synthetic message'})).rejects.toThrow('Channel mismatch');
  const job={id:'job',tenant_id:other,inbound_message_id:'in',lease_token:'lease'};
  await expect(repo.context(job)).rejects.toThrow('Channel mismatch');
  expect(()=>repo.prepare(job,'Synthetic reply')).toThrow('Channel mismatch');expect(rpc).not.toHaveBeenCalled();
 });
 it('authenticates with the pilot secret, filters recipients, records phone-app echoes and ignores history and group turns',async()=>{
  const ingest=vi.fn(),ingestEcho=vi.fn(),recordStatus=vi.fn(),repo={ingest,ingestEcho,recordStatus,isAllowedIdentity:vi.fn().mockResolvedValue(false)} as unknown as MessagingRepository;
  const turn=(from:string,id:string)=>({from,id,timestamp:String(Math.floor(Date.now()/1000)),type:'text',text:{body:'Synthetic message'}});
  const payload={object:'whatsapp_business_account',entry:[{changes:[
   {field:'history',value:{messages:'not an inbound turn'}},
   {field:'smb_message_echoes',value:{metadata:{phone_number_id:'9100'},message_echoes:[{to:phone,id:'echo',timestamp:String(Math.floor(Date.now()/1000)),type:'text',text:{body:'Synthetic representative reply'}}]}},
   {field:'messages',value:{metadata:{phone_number_id:'9100'},messages:[turn(phone,'approved'),turn(second,'unapproved'),{...turn(phone,'group'),group_id:'group'}, {...turn(phone,'echo-marked'),is_echo:true}]}}
  ]}]};
  const raw=JSON.stringify(payload);
  const request=(key:string)=>new Request('https://example.test/api/webhooks/whatsapp/pilot',{method:'POST',body:raw,headers:{'x-hub-signature-256':'sha256='+createHmac('sha256',key).update(raw).digest('hex')}});
  const options={appSecret:secret,phoneNumberId:'9100',recipients:[phone],repository:repo};
  expect((await receiveWebhook(request('other-app-secret'),options)).status).toBe(403);expect(ingest).not.toHaveBeenCalled();
  expect((await receiveWebhook(request(secret),options)).status).toBe(200);expect(ingest).toHaveBeenCalledOnce();
  expect(ingest.mock.calls[0][0].providerMessageId).toBe('approved');
  expect(ingestEcho).toHaveBeenCalledOnce();expect(ingestEcho.mock.calls[0][0]).toMatchObject({providerMessageId:'echo',to:phone});
 });
 it('logs only the coexistence account event name and never the payload or an injected name',async()=>{
  const ingest=vi.fn(),recordStatus=vi.fn(),repo={ingest,recordStatus} as unknown as MessagingRepository;
  const payload={object:'whatsapp_business_account',entry:[{id:'7700',changes:[
   {field:'account_update',value:{event:'ACCOUNT_OFFBOARDED',secret_detail:'must-not-appear'}},
   {field:'account_update',value:{event:'bad\ninjected log line'}},
  ]}]};
  const raw=JSON.stringify(payload);
  const request=new Request('https://example.test/api/webhooks/whatsapp/pilot',{method:'POST',body:raw,headers:{'x-hub-signature-256':'sha256='+createHmac('sha256',secret).update(raw).digest('hex')}});
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  try{
   expect((await receiveWebhook(request,{appSecret:secret,phoneNumberId:'9100',recipients:[phone],repository:repo})).status).toBe(200);
   expect(warn.mock.calls.map(c=>c.join(' '))).toEqual(['whatsapp_account_update:ACCOUNT_OFFBOARDED','whatsapp_account_update:UNRECOGNIZED']);
   expect(ingest).not.toHaveBeenCalled();
  }finally{warn.mockRestore();}
 });
 it('does not log account events from unsigned requests',async()=>{
  const repo={ingest:vi.fn(),recordStatus:vi.fn()} as unknown as MessagingRepository;
  const raw=JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'account_update',value:{event:'ACCOUNT_RECONNECTED'}}]}]});
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  try{
   const request=new Request('https://example.test/api/webhooks/whatsapp/pilot',{method:'POST',body:raw,headers:{'x-hub-signature-256':'sha256=00'}});
   expect((await receiveWebhook(request,{appSecret:secret,phoneNumberId:'9100',recipients:[phone],repository:repo})).status).toBe(403);
   expect(warn).not.toHaveBeenCalled();
  }finally{warn.mockRestore();}
 });
 it('requires an explicit dashboard channel when more than one is enabled',()=>{
  expect(availabilityChannel([{dashboard_active:false,id:'test'}])?.id).toBe('test');
  expect(availabilityChannel([{dashboard_active:false,id:'test'},{dashboard_active:false,id:'pilot'}])).toBeNull();
  expect(availabilityChannel([{dashboard_active:false,id:'test'},{dashboard_active:true,id:'pilot'}])?.id).toBe('pilot');
 });
});

describe('durable pilot guards',()=>{
 let db:PGlite,channel:string;
 const rows=async<T=Record<string,unknown>>(sql:string,args:unknown[]=[]) => (await db.query<T>(sql,args)).rows;
 const ingest=async(id:string,from=phone,user:string|null=null)=>rows<{v:string|null}>("select public.ingest_moderated_message('9100',$1,$2,null,now(),'text','Synthetic customer turn',$3) as v",[id,from,user]);
 const claim=async()=> (await rows<{id:string;lease_token:string}>("select * from public.claim_message_job('9100')"))[0];
 const prepare=async(job:{id:string;lease_token:string})=>(await rows<{v:PreparedReply|null}>("select public.prepare_message_reply($1,$2,'Synthetic reply') as v",[job.id,job.lease_token]))[0].v;
 async function authorize(sending=true,allowed=[phone,second]) {
  await db.query("insert into public.whatsapp_pilot_authorizations(tenant_id,channel_id,approved_at,receiving_enabled,sending_enabled,allowed_recipients) values($1,$2,now(),true,$3,$4)",[tenant,channel,sending,allowed]);
  for(const recipient of allowed)await db.query("insert into public.assistant_approved_recipients(tenant_id,channel_id,recipient,approved_by) values($1,$2,$3,$4)",[tenant,channel,recipient,owner]);
  await db.query("update public.whatsapp_channels set enabled=true where id=$1",[channel]);
 }
 async function selectChats(ids:string[]) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
  await db.exec('set role authenticated');
  await db.query("select public.set_assistant_availability($1,'selected',$2)",[channel,ids]);
  await db.exec('reset role');
 }
 async function conversations(){return rows<{id:string;customer_id:string}>('select id,customer_id from public.conversations where channel_id=$1 order by id',[channel]);}
 async function selectedTurn(id='selected'){
  await ingest('initial');const [c]=await conversations();await selectChats([c.id]);await ingest(id);await db.exec("update public.messages set moderation_state='clear'");return c;
 }
 beforeAll(async()=>{
  db=new PGlite();await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
  for(const file of (await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
 });
 afterAll(async()=>{await db?.close();});
 beforeEach(async()=>{
  await db.exec('reset role;truncate public.tenants,auth.users cascade');
  await db.query("insert into public.tenants(id,name,slug) values($1,'Synthetic pilot','pilot'),($2,'Other synthetic tenant','other')",[tenant,other]);
  await db.query('insert into auth.users values($1),($2)',[owner,viewer]);
  await db.query("insert into public.tenant_memberships values($1,$2,'owner'),($1,$3,'viewer')",[tenant,owner,viewer]);
  channel=(await rows<{id:string}>("insert into public.whatsapp_channels(tenant_id,phone_number_id,mode,assistant_scope) values($1,'9100','pilot','all') returning id",[tenant]))[0].id;
 });
 it('creates no live channel or authorization in the migration and defaults new pilot channels off',async()=>{
  expect(await rows('select enabled,assistant_scope from public.whatsapp_channels')).toEqual([{enabled:false,assistant_scope:'off'}]);
  expect(await rows('select * from public.whatsapp_pilot_authorizations')).toEqual([]);
  await expect(ingest('disabled')).rejects.toThrow('disabled');
  await db.query("update public.whatsapp_channels set enabled=true where id=$1",[channel]);
  await expect(ingest('not-approved')).rejects.toThrow('disabled');
  await expect(db.query("update public.whatsapp_channels set assistant_scope='all' where id=$1",[channel])).rejects.toThrow('whatsapp_pilot_scope_check');
 });
 it('requires receive approval, the database allowlist and a selected chat while the dashboard controls the database send gate',async()=>{
  await authorize(false,[phone]);
  expect((await ingest('unapproved',second))[0].v).toBeNull();expect(await conversations()).toHaveLength(0);
  await selectedTurn();expect((await rows<{sending_enabled:boolean}>('select sending_enabled from public.whatsapp_pilot_authorizations where channel_id=$1',[channel]))[0].sending_enabled).toBe(true);
  const job=await claim();expect(job).toBeDefined();expect(await prepare(job)).toMatchObject({tenant_id:tenant,phone_number_id:'9100',recipient:phone});
 });
 it('turns the database send gate off and on with dashboard availability without replaying queued work',async()=>{
  await authorize(false,[phone]);const conversation=await selectedTurn('first-selected');
  await ingest('queued-before-off');await db.exec("update public.messages set moderation_state='clear'");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  await db.query("select public.set_assistant_availability($1,'off',array[]::uuid[])",[channel]);await db.exec('reset role');
  expect((await rows<{sending_enabled:boolean}>('select sending_enabled from public.whatsapp_pilot_authorizations where channel_id=$1',[channel]))[0].sending_enabled).toBe(false);
  expect(await claim()).toBeUndefined();
  await selectChats([conversation.id]);
  expect((await rows<{sending_enabled:boolean}>('select sending_enabled from public.whatsapp_pilot_authorizations where channel_id=$1',[channel]))[0].sending_enabled).toBe(true);
  expect(await claim()).toBeUndefined();
  await ingest('fresh-after-on');await db.exec("update public.messages set moderation_state='clear'");expect(await claim()).toBeDefined();
 });
 it('lets an admin preapprove a local-format number before any chat exists and auto-selects its first inbound chat',async()=>{
  await authorize(false,[phone]);await db.query('delete from public.assistant_approved_recipients where channel_id=$1',[channel]);
  await db.query('update public.whatsapp_channels set dashboard_active=true where id=$1',[channel]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  expect((await rows<{v:string}>("select public.approve_assistant_recipient($1,'٠١٠٠٠٠٠٠٠٠١','Ziad') as v",[channel]))[0].v).toBe(phone);
  await db.query("select public.set_assistant_availability($1,'selected',array[]::uuid[])",[channel]);
  await expect(db.query("insert into public.assistant_approved_recipients(tenant_id,channel_id,recipient) values($1,$2,$3)",[tenant,channel,second])).rejects.toThrow();
  await db.exec('reset role');
  expect(await rows('select conversation_id from public.assistant_approved_recipients where channel_id=$1',[channel])).toEqual([{conversation_id:null}]);
  await ingest('first-approved-message');const [conversation]=await conversations();
  expect(await rows('select conversation_id from public.assistant_approved_recipients where channel_id=$1',[channel])).toEqual([{conversation_id:conversation.id}]);
  expect(await rows('select conversation_id from public.assistant_selected_conversations where channel_id=$1',[channel])).toEqual([{conversation_id:conversation.id}]);
 });
 it('deduplicates deliveries and retains uncertain sends for review without retry',async()=>{
  await authorize();await selectedTurn();
  const first=(await ingest('duplicate'))[0].v;expect((await ingest('duplicate'))[0].v).toBe(first);
  expect(await rows("select id from public.messages where provider_message_id='duplicate'")).toHaveLength(1);
  await db.exec("update public.messages set moderation_state='clear'");const job=await claim();await prepare(job);
  await db.query("select public.fail_message_job($1,$2,'needs_review','network_outcome_unknown')",[job.id,job.lease_token]);
  expect(await claim()).toBeUndefined();await expect(prepare(job)).rejects.toThrow('lease');
  expect(await rows("select id from public.messages where direction='outbound'")).toHaveLength(1);
 });
 it('stores a voice note transcript once, only under the job lease and only on an inbound audio message',async()=>{
  await authorize();await selectedTurn();await db.exec("update public.message_jobs set state='skipped'");
  await rows("select public.ingest_moderated_message('9100','voice',$1,null,now(),'audio',null,null,null,'555')",[phone]);
  await db.exec("update public.messages set moderation_state='clear'");
  const job=await claim();
  const record=(lease:string,text:string|null)=>rows<{v:boolean}>('select public.record_voice_transcript($1,$2,$3) as v',[job.id,lease,text]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  await expect(record(job.lease_token,'Synthetic transcript')).rejects.toThrow(/permission denied/);
  await db.exec('reset role');
  await expect(record('00000000-0000-4000-8000-000000000000','Synthetic transcript')).rejects.toThrow('Invalid job lease');
  for(const text of [null,'   ','x'.repeat(16385)])await expect(record(job.lease_token,text)).rejects.toThrow('Invalid transcript');
  expect((await record(job.lease_token,'Synthetic transcript'))[0].v).toBe(true);
  expect((await record(job.lease_token,'A second, different transcript'))[0].v).toBe(false);
  expect(await rows("select body,media_id from public.messages where provider_message_id='voice'")).toEqual([{body:'Synthetic transcript',media_id:'555'}]);
  // A typed message is never overwritten through this path.
  await db.query("delete from public.message_jobs where id<>$1",[job.id]);
  await db.query("update public.message_jobs set inbound_message_id=(select id from public.messages where provider_message_id='selected') where id=$1",[job.id]);
  expect((await record(job.lease_token,'Synthetic transcript'))[0].v).toBe(false);
  expect(await rows("select body from public.messages where provider_message_id='selected'")).toEqual([{body:'Synthetic customer turn'}]);
  await db.query("update public.message_jobs set leased_until=now()-interval '1 second' where id=$1",[job.id]);
  await expect(record(job.lease_token,'Late transcript')).rejects.toThrow('Invalid job lease');
 });
 it('stores a WhatsApp Business app reply as outbound history and pauses unsent AI work',async()=>{
  await authorize();const c=await selectedTurn('before-human-app');
  await ingest('queued-for-ai');
  const first=(await rows<{v:string|null}>("select public.ingest_whatsapp_app_echo('9100','app-echo-1',$1,now(),'text','Synthetic representative reply',null,null) as v",[phone]))[0].v;
  expect(first).toBeTruthy();
  expect((await rows<{v:string|null}>("select public.ingest_whatsapp_app_echo('9100','app-echo-1',$1,now(),'text','Synthetic representative reply',null,null) as v",[phone]))[0].v).toBe(first);
  expect(await rows("select id from public.messages where provider_message_id='app-echo-1' and direction='outbound' and delivery_status='sent'")).toHaveLength(1);
  expect((await rows<{automation_mode:string}>('select automation_mode from public.conversations where id=$1',[c.id]))[0].automation_mode).toBe('human');
  expect(await rows("select id from public.message_jobs where state in ('pending','processing')")).toHaveLength(0);
  expect((await rows<{v:string|null}>("select public.ingest_whatsapp_app_echo('9100','denied-echo',$1,now(),'text','Denied',null,null) as v",['201099999999']))[0].v).toBeNull();
 });
 it('recovers expired sends during a send pause and continues to settle receipts without replay',async()=>{
  await authorize();await selectedTurn();const job=await claim();const reply=await prepare(job);
  await db.query("update public.message_jobs set leased_until=now()-interval '1 minute' where id=$1",[job.id]);
  await db.query('update public.whatsapp_pilot_authorizations set sending_enabled=false,receiving_enabled=false where channel_id=$1',[channel]);
  await db.query("update public.whatsapp_channels set enabled=false where id=$1",[channel]);
  await db.query("select public.recover_pilot_sends('9100',$1)",[other]);
  expect((await rows<{state:string}>('select state from public.message_jobs where id=$1',[job.id]))[0].state).toBe('sending');
  await db.query("select public.recover_pilot_sends('9100',$1)",[tenant]);
  expect((await rows<{state:string}>('select state from public.message_jobs where id=$1',[job.id]))[0].state).toBe('needs_review');
  await db.query("update public.messages set provider_message_id='synthetic-delivery' where id=$1",[reply!.outbound_id]);
  await db.exec("select public.record_whatsapp_status('9100','synthetic-delivery','delivered',now(),null);select public.record_whatsapp_status('9100','synthetic-delivery','delivered',now(),null)");
  expect((await rows<{delivery_status:string}>('select delivery_status from public.messages where id=$1',[reply!.outbound_id]))[0].delivery_status).toBe('delivered');
  expect(await claim()).toBeUndefined();
 });
 it('blocks unselected, paused and revoked work, including an already claimed generation',async()=>{
  await authorize(true,[phone]);const c=await selectedTurn();await ingest('other-person',second);
  await db.exec("update public.messages set moderation_state='clear'");const job=await claim();
  await db.query("update public.conversations set automation_mode='human',automation_epoch=automation_epoch+1 where id=$1",[c.id]);
  expect(await prepare(job)).toBeNull();expect(await claim()).toBeUndefined();
  await db.query("update public.conversations set automation_mode='auto' where id=$1",[c.id]);await ingest('before-revoke');const revoked=await claim();
  await db.query('update public.whatsapp_pilot_authorizations set sending_enabled=false where channel_id=$1',[channel]);
  await expect(prepare(revoked)).rejects.toThrow('lease');
  await db.query('update public.whatsapp_pilot_authorizations set sending_enabled=true where channel_id=$1',[channel]);
  expect(await claim()).toBeUndefined();
 });
 it('supports verified aliases without transferring approval to retired identities or other channels',async()=>{
  await authorize(true,[phone]);await ingest('paired',phone,'EG.Synthetic');
  expect((await ingest('hidden','EG.Synthetic','EG.Synthetic'))[0].v).toBeTruthy();
  await db.query("select public.update_whatsapp_identity('9100','change','EG.Synthetic',null,'EG.NewSynthetic',now())");
  expect((await ingest('after-change','EG.NewSynthetic','EG.NewSynthetic'))[0].v).toBeNull();
  await expect(db.query('insert into public.whatsapp_pilot_authorizations(tenant_id,channel_id) values($1,$2)',[other,channel])).rejects.toThrow();
 });
 async function setScope(scope:string){
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  try{await db.query('select public.set_assistant_availability($1,$2,array[]::uuid[])',[channel,scope]);}finally{await db.exec('reset role');}
 }
 const stranger='201099999999';
 it('keeps Assistant on locked: no dashboard switch, no stored scope and no stranger intake until go-live approval',async()=>{
  await authorize(true,[phone]);await selectedTurn();
  await expect(setScope('all')).rejects.toThrow('locked');
  await expect(db.query("update public.whatsapp_channels set assistant_scope='all' where id=$1",[channel])).rejects.toThrow('whatsapp_pilot_scope_check');
  expect((await ingest('stranger-locked',stranger))[0].v).toBeNull();
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  expect((await rows<{v:boolean}>('select public.assistant_all_chats_unlocked($1) as v',[channel]))[0].v).toBe(false);
  await expect(db.query('select public.whatsapp_pilot_all_chats($1)',[channel])).rejects.toThrow();
  await expect(db.query('update public.whatsapp_pilot_authorizations set all_chats_approved_at=now()')).rejects.toThrow();
  await db.exec('reset role');
 });
 it('answers any customer from their first message once Assistant on is unlocked, and re-locking stops it',async()=>{
  await authorize(false,[phone]);
  await db.query('update public.whatsapp_pilot_authorizations set all_chats_approved_at=now() where channel_id=$1',[channel]);
  await setScope('all');
  expect((await rows<{sending_enabled:boolean}>('select sending_enabled from public.whatsapp_pilot_authorizations where channel_id=$1',[channel]))[0].sending_enabled).toBe(true);
  expect((await ingest('stranger-first',stranger))[0].v).toBeTruthy();await db.exec("update public.messages set moderation_state='clear'");
  const job=await claim();expect(job).toBeDefined();expect(await prepare(job)).toMatchObject({recipient:stranger,tenant_id:tenant});
  expect((await rows<{v:boolean}>("select public.is_allowed_whatsapp_identity('9100',$1,array[]::text[]) as v",[stranger]))[0].v).toBe(true);
  await ingest('stranger-queued',stranger);
  await db.query('update public.whatsapp_pilot_authorizations set all_chats_approved_at=null where channel_id=$1',[channel]);
  expect(await rows('select assistant_scope from public.whatsapp_channels where id=$1',[channel])).toEqual([{assistant_scope:'off'}]);
  expect((await rows<{sending_enabled:boolean}>('select sending_enabled from public.whatsapp_pilot_authorizations where channel_id=$1',[channel]))[0].sending_enabled).toBe(false);
  expect(await rows("select state from public.message_jobs j join public.messages m on m.id=j.inbound_message_id where m.provider_message_id='stranger-queued'")).toEqual([{state:'skipped'}]);
  expect((await ingest('stranger-after-relock',stranger))[0].v).toBeNull();
  expect((await rows<{v:boolean}>("select public.is_allowed_whatsapp_identity('9100',$1,array[]::text[]) as v",[stranger]))[0].v).toBe(false);
  expect(await claim()).toBeUndefined();
 });
 it('lets an admin rename an approved tester without cancelling queued replies',async()=>{
  await authorize(true,[phone]);await db.query('update public.whatsapp_channels set dashboard_active=true where id=$1',[channel]);
  await selectedTurn('before-rename');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  await db.query("select public.approve_assistant_recipient($1,$2,'Mariam')",[channel,phone]);await db.exec('reset role');
  expect(await rows('select display_name from public.assistant_approved_recipients where recipient=$1',[phone])).toEqual([{display_name:'Mariam'}]);
  expect(await claim()).toBeDefined();
 });
 it('guards staff photo replies exactly like text replies and attaches media only while sending',async()=>{
  await authorize();const c=await selectedTurn();await db.query("update public.conversations set automation_mode='human' where id=$1",[c.id]);
  const request='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const args=[owner,c.id,request,'Synthetic caption','9100',[phone]];
  const image=(values:unknown[])=>rows<{v:{state:string;reply?:PreparedReply}}>('select public.prepare_manual_image_reply($1,$2,$3,$4,$5,$6) as v',values);
  await expect(image([viewer,...args.slice(1)])).rejects.toThrow('access denied');
  await expect(image([...args.slice(0,5),[second]])).rejects.toThrow('guard');
  await expect(image([...args.slice(0,3),'x'.repeat(1025),...args.slice(4)])).rejects.toThrow('Invalid reply');
  const [first]=await image(args);
  expect(first.v).toMatchObject({state:'new',reply:{tenant_id:tenant,body:'Synthetic caption',recipient:phone}});
  expect(await rows('select message_type,body,media_id,delivery_status from public.messages where id=$1',[first.v.reply!.outbound_id])).toEqual([{message_type:'image',body:'Synthetic caption',media_id:null,delivery_status:'sending'}]);
  expect((await image(args))[0].v).toEqual({state:'sending'});
  await expect(db.query('select public.prepare_manual_reply($1,$2,$3,$4,$5,$6)',args)).rejects.toThrow('identity conflict');
  await expect(db.query("select public.attach_manual_reply_media($1,'not-a-media-id')",[request])).rejects.toThrow('Invalid media');
  await db.query("select public.attach_manual_reply_media($1,'123456789')",[request]);
  await expect(db.query("select public.attach_manual_reply_media($1,'987654321')",[request])).rejects.toThrow('not an image');
  expect((await rows<{media_id:string}>('select media_id from public.messages where id=$1',[first.v.reply!.outbound_id]))[0].media_id).toBe('123456789');
  await db.query("select public.finish_manual_reply($1,'sent','wamid.synthetic-photo',null)",[request]);
  await expect(db.query("select public.attach_manual_reply_media($1,'123456789')",[request])).rejects.toThrow('not sending');
  const textRequest='ffffffff-ffff-4fff-8fff-ffffffffffff';
  await rows('select public.prepare_manual_reply($1,$2,$3,$4,$5,$6)',[owner,c.id,textRequest,'Synthetic text','9100',[phone]]);
  await expect(db.query("select public.attach_manual_reply_media($1,'123456789')",[textRequest])).rejects.toThrow('not an image');
  const [captionless]=await image([owner,c.id,'abababab-abab-4bab-8bab-abababababab',null,'9100',[phone]]);
  expect(captionless.v.reply?.body).toBe('');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  await expect(image(args)).rejects.toThrow();
  await expect(db.query("select public.attach_manual_reply_media($1,'1')",[request])).rejects.toThrow();
  await expect(db.query("select public.prepare_manual_message($1,$2,$3,'text','x','9100',array[$4])",[owner,c.id,request,phone])).rejects.toThrow();
  await db.exec('reset role');
 });
 it('guards satisfaction surveys like staff replies, keeps the assistant on and records only the surveyed customer’s first rating',async()=>{
  await authorize();const c=await selectedTurn();
  const request='cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd',retry='cececece-cece-4cec-8cec-cececececece';
  const args=[owner,c.id,request,'ar','Synthetic survey question','9100',[phone]];
  const survey=(values:unknown[])=>rows<{v:{state:string;reply?:PreparedReply}}>('select public.prepare_satisfaction_survey($1,$2,$3,$4,$5,$6,$7) as v',values);
  await expect(survey([viewer,...args.slice(1)])).rejects.toThrow('access denied');
  await expect(survey([...args.slice(0,6),[second]])).rejects.toThrow('guard');
  await expect(survey([...args.slice(0,5),'9999',[phone]])).rejects.toThrow('guard');
  for(const [language,body] of [['fr','Synthetic'],['ar','  '],['ar','x'.repeat(1025)]])await expect(survey([...args.slice(0,3),language,body,...args.slice(5)])).rejects.toThrow('Invalid survey');
  await db.query("update public.conversations set last_inbound_at=now()-interval '25 hours' where id=$1",[c.id]);
  await expect(survey(args)).rejects.toThrow('window expired');
  await db.query("update public.conversations set last_inbound_at=now() where id=$1",[c.id]);
  const [first]=await survey(args);
  expect(first.v).toMatchObject({state:'new',reply:{tenant_id:tenant,recipient:phone,body:'Synthetic survey question'}});
  expect(await rows('select message_type,body,delivery_status from public.messages where id=$1',[first.v.reply!.outbound_id])).toEqual([{message_type:'interactive',body:'Synthetic survey question',delivery_status:'sending'}]);
  // Unlike a personal reply, a survey does not pause the assistant.
  expect(await rows('select automation_mode,attention_state from public.conversations where id=$1',[c.id])).toEqual([{automation_mode:'auto',attention_state:'none'}]);
  expect((await survey(args))[0].v).toEqual({state:'sending'});
  await expect(survey([...args.slice(0,3),'en',...args.slice(4)])).rejects.toThrow('identity conflict');
  await expect(survey([owner,c.id,retry,'ar','Synthetic survey question','9100',[phone]])).rejects.toThrow('Survey already sent');
  await db.query("select public.finish_manual_reply($1,'sent','wamid.synthetic-survey',null)",[request]);
  const answer=(provider:string,from:string,score:number,channelPhone='9100')=>rows<{v:boolean}>('select public.record_survey_response($1,$2,$3,null,$4,$5) as v',[channelPhone,provider,from,request,score]);
  expect((await answer('tap-other-customer',second,5))[0].v).toBe(false);
  expect((await answer('tap-other-channel',phone,5,'9999'))[0].v).toBe(false);
  expect((await rows<{v:boolean}>("select public.record_survey_response('9100','tap-unknown',$1,null,$2,5) as v",[phone,retry]))[0].v).toBe(false);
  for(const score of [0,6,null])await expect(answer('tap-invalid',phone,score as number)).rejects.toThrow('Invalid survey response');
  expect((await answer('tap-first',phone,2))[0].v).toBe(true);
  expect((await answer('tap-first',phone,2))[0].v).toBe(true);// A webhook replay is idempotent.
  expect((await answer('tap-later',phone,5))[0].v).toBe(false);// The first rating is kept.
  expect(await rows('select score,response_provider_id from public.satisfaction_surveys where id=$1',[request])).toEqual([{score:2,response_provider_id:'tap-first'}]);
  // A low rating flags the chat for staff while the assistant stays on.
  expect(await rows('select automation_mode,attention_state,attention_reason from public.conversations where id=$1',[c.id])).toEqual([{automation_mode:'auto',attention_state:'waiting',attention_reason:'low_rating'}]);
  expect(await rows("select event_type from public.conversation_events where conversation_id=$1 and event_type like 'survey%' order by event_type",[c.id])).toEqual([{event_type:'survey_answered'},{event_type:'survey_sent'}]);
  // Only members of the tenant can read ratings; only the service role can send or record them.
  const outsider='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await db.query('insert into auth.users values($1)',[outsider]);await db.query("insert into public.tenant_memberships values($1,$2,'owner')",[other,outsider]);
  for(const [user,count] of [[viewer,1],[outsider,0]] as const){
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);await db.exec('set role authenticated');
   expect(await rows('select id from public.satisfaction_surveys')).toHaveLength(count);
   await expect(survey(args)).rejects.toThrow(/permission denied/);
   await expect(answer('tap-client',phone,5)).rejects.toThrow(/permission denied/);
   await expect(db.query("update public.satisfaction_surveys set score=5")).rejects.toThrow();
   await db.exec('reset role');
  }
 });
 it('lets staff retry a survey whose send failed, but never one that may have been sent',async()=>{
  await authorize();const c=await selectedTurn();
  const send=(id:string)=>rows<{v:{state:string}}>("select public.prepare_satisfaction_survey($1,$2,$3,'en','Synthetic survey question','9100',$4) as v",[owner,c.id,id,[phone]]);
  await send('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1');
  await db.query("select public.finish_manual_reply('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','failed',null,'meta_http_400')");
  expect((await send('b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2'))[0].v.state).toBe('new');
  await db.query("select public.finish_manual_reply('b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2','needs_review',null,'network_outcome_unknown')");
  await expect(send('c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3')).rejects.toThrow('Survey already sent');
 });
 it('forgets surveys and their ratings when staff reset the conversation, so a new survey can be sent at once',async()=>{
  await authorize();const c=await selectedTurn();
  const first='d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4',second='e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5',third='f6f6f6f6-f6f6-4f6f-8f6f-f6f6f6f6f6f6';
  const send=(id:string)=>rows<{v:{state:string}}>("select public.prepare_satisfaction_survey($1,$2,$3,'en','Synthetic survey question','9100',$4) as v",[owner,c.id,id,[phone]]);
  const answer=(id:string,provider:string)=>rows<{v:boolean}>("select public.record_survey_response('9100',$1,$2,null,$3,1) as v",[provider,phone,id]);
  const reset=async(user:string)=>{
   const [{version}]=await rows<{version:string}>('select updated_at::text as version from public.conversations where id=$1',[c.id]);
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);await db.exec('set role authenticated');
   try{await db.query('select public.reset_conversation_context($1,$2)',[c.id,version]);}finally{await db.exec('reset role');}
  };
  await send(first);await db.query("select public.finish_manual_reply($1,'sent','wamid.synthetic-reset-survey',null)",[first]);
  expect((await answer(first,'tap-before-reset'))[0].v).toBe(true);
  await expect(send(second)).rejects.toThrow('Survey already sent');
  // Someone without inbox access cannot reset, so the survey limit stays.
  await expect(reset(viewer)).rejects.toThrow('access denied');
  expect(await rows('select id from public.satisfaction_surveys where conversation_id=$1',[c.id])).toHaveLength(1);
  await reset(owner);
  expect(await rows('select id from public.satisfaction_surveys where conversation_id=$1',[c.id])).toEqual([]);
  // The transcript, including the survey message, is kept.
  expect(await rows("select id from public.messages where conversation_id=$1 and message_type='interactive'",[c.id])).toHaveLength(1);
  // A late tap on the forgotten survey is ignored; a new survey goes out within the same 24 hours.
  expect((await answer(first,'tap-after-reset'))[0].v).toBe(false);
  expect((await send(second))[0].v.state).toBe('new');
  await expect(send(third)).rejects.toThrow('Survey already sent');
  expect(await rows('select id,score from public.satisfaction_surveys where conversation_id=$1',[c.id])).toEqual([{id:second,score:null}]);
  // Applying the migration also clears surveys from resets made before it existed.
  await db.query("update public.satisfaction_surveys set created_at=now()-interval '1 minute' where id=$1",[second]);
  await db.query("update public.conversations set context_reset_at=now()-interval '30 seconds' where id=$1",[c.id]);
  await db.exec(await readFile(new URL('../supabase/migrations/20261210140000_reset_clears_surveys.sql',import.meta.url),'utf8'));
  expect(await rows('select id from public.satisfaction_surveys where conversation_id=$1',[c.id])).toEqual([]);
 });
 it('waits for a quick burst before answering, ignores reactions, and drops a reply when the customer wrote again',async()=>{
  await authorize(true,[phone]);await selectedTurn('burst-first');
  const claimSettled=async(ms:number)=>(await rows<{id:string;lease_token:string;inbound_message_id:string}>("select * from public.claim_message_job('9100',$1)",[ms]))[0];
  const supersede=async(job:{id:string;lease_token:string})=>(await rows<{v:boolean}>('select public.supersede_message_job($1,$2) as v',[job.id,job.lease_token]))[0].v;
  // A message that has just arrived waits for the settle time; without one it is claimed at once.
  expect(await claimSettled(3000)).toBeUndefined();
  await db.exec("update public.messages set created_at=created_at-interval '5 seconds'");
  const job=await claimSettled(3000);expect(job).toBeDefined();
  // A reaction while the reply is written is not a new question.
  await rows("select public.ingest_moderated_message('9100','burst-reaction',$1,null,now(),'reaction','👍',null)",[phone]);
  expect(await supersede(job)).toBe(false);
  await expect(supersede({...job,lease_token:'00000000-0000-4000-8000-000000000000'})).rejects.toThrow('Invalid job lease');
  // A new text means this reply is dropped and the newer message answered instead.
  await ingest('burst-second');
  expect(await supersede(job)).toBe(true);
  expect((await rows<{state:string;error_code:string}>('select state,error_code from public.message_jobs where id=$1',[job.id]))[0])
    .toEqual({state:'skipped',error_code:'superseded_by_newer_inbound'});
  await expect(supersede(job)).rejects.toThrow('Invalid job lease');
  await db.exec("update public.messages set moderation_state='clear',created_at=created_at-interval '5 seconds'");
  const next=await claimSettled(3000);
  expect((await rows<{provider_message_id:string}>('select provider_message_id from public.messages where id=$1',[next.inbound_message_id]))[0].provider_message_id).toBe('burst-second');
 });
 it('queues one Microsoft List row when a follow-up is ready, only when enabled, and settles it under a lease',async()=>{
  await authorize();const c=await selectedTurn();
  const ready=async(name='Synthetic Customer',purpose='personal',reason='human_requested')=>db.query(`update public.conversations set followup_state='ready',followup_purpose=$2,
    followup_role=case when $2='career' then 'Synthetic role' end,followup_name=$3,followup_phone='201000000009',attention_state='waiting',attention_reason=$4,
    attention_summary='Synthetic summary',attention_since=coalesce(attention_since,now()) where id=$1`,[c.id,purpose,name,reason]);
  const reset=()=>db.query("update public.conversations set followup_state='none',followup_name=null,followup_phone=null,followup_role=null,followup_purpose='personal' where id=$1",[c.id]);
  const queued=()=>rows<{kind:string;customer_name:string;mobile:string;details:string;state:string}>('select kind,customer_name,mobile,details,state from public.list_exports order by created_at');
  await ready();expect(await queued()).toEqual([]);// Off until enabled for the tenant.
  await reset();await db.query('insert into public.list_export_settings(tenant_id,enabled) values($1,true)',[tenant]);
  await ready();await db.query("update public.conversations set followup_name='Synthetic Customer' where id=$1",[c.id]);await ready();
  expect(await queued()).toEqual([{kind:'callback',customer_name:'Synthetic Customer',mobile:'201000000009',details:'Synthetic summary',state:'pending'}]);
  // A new request in the same chat is a new row; the same request is never queued twice.
  await reset();await db.query("update public.conversations set attention_since=now()+interval '1 minute' where id=$1",[c.id]);
  await ready('Synthetic Applicant','career','career_application');
  expect((await queued()).map(row=>[row.kind,row.details])).toEqual([['callback','Synthetic summary'],['job_application','Synthetic summary · Role: Synthetic role']]);
  const claim=async(t=tenant)=>(await rows<{id:string;lease_token:string;attempts:number}>('select * from public.claim_list_export($1)',[t]))[0];
  const finish=(id:string,lease:string,state:string,item:string|null=null,code:string|null=null)=>db.query('select public.finish_list_export($1,$2,$3,$4,$5)',[id,lease,state,item,code]);
  expect(await claim(other)).toBeUndefined();// Another tenant never sees these rows.
  const first=await claim();const second=await claim();expect(first.id).not.toBe(second.id);expect(await claim()).toBeUndefined();
  await expect(finish(first.id,'00000000-0000-4000-8000-000000000000','sent','1')).rejects.toThrow('Invalid export lease');
  await expect(finish(first.id,first.lease_token,'sent',null)).rejects.toThrow('Invalid export result');
  await finish(first.id,first.lease_token,'sent','17');
  await expect(finish(first.id,first.lease_token,'sent','17')).rejects.toThrow('Invalid export lease');
  // A failure that wrote nothing is retried later with backoff; it is not due yet.
  await finish(second.id,second.lease_token,'retry',null,'graph_items_http_429');
  expect(await rows('select state,error_code,next_attempt_at>now() as later from public.list_exports where id=$1',[second.id])).toEqual([{state:'pending',error_code:'graph_items_http_429',later:true}]);
  expect(await claim()).toBeUndefined();
  await db.query('update public.list_exports set next_attempt_at=now() where id=$1',[second.id]);
  const again=await claim();expect(again).toMatchObject({id:second.id,attempts:2});
  // A lease that runs out mid-send may have written the row: keep it for review, never resend.
  await db.query("update public.list_exports set leased_until=now()-interval '1 second' where id=$1",[second.id]);
  expect(await claim()).toBeUndefined();
  expect(await rows('select state,error_code from public.list_exports where id=$1',[second.id])).toEqual([{state:'needs_review',error_code:'export_lease_expired'}]);
  await expect(finish(again.id,again.lease_token,'sent','18')).rejects.toThrow('Invalid export lease');
  // Retries end as failed after eight attempts.
  await db.query("update public.list_exports set state='pending',attempts=7,next_attempt_at=now(),completed_at=null,error_code=null where id=$1",[second.id]);
  const last=await claim();await finish(last.id,last.lease_token,'retry',null,'graph_items_http_403');
  expect(await rows('select state from public.list_exports where id=$1',[second.id])).toEqual([{state:'failed'}]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  await expect(db.exec('select * from public.list_exports')).rejects.toThrow(/permission denied/);
  await expect(db.exec('select * from public.list_export_settings')).rejects.toThrow(/permission denied/);
  await expect(db.query('select * from public.claim_list_export($1)',[tenant])).rejects.toThrow(/permission denied/);
  await db.exec('reset role');
 });
 it('protects service-only controls and manual sends with tenant membership and both allowlists',async()=>{
  await authorize();const c=await selectedTurn();await db.query("update public.conversations set automation_mode='human' where id=$1",[c.id]);
  const request='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const args=[owner,c.id,request,'Synthetic personal reply','9100',[phone]];
  await expect(db.query('select public.prepare_manual_reply($1,$2,$3,$4,$5,$6)',[viewer,...args.slice(1)])).rejects.toThrow('access denied');
  await expect(db.query('select public.prepare_manual_reply($1,$2,$3,$4,$5,$6)',[...args.slice(0,5),[second]])).rejects.toThrow('guard');
  expect((await rows<{v:{reply:PreparedReply}}> ('select public.prepare_manual_reply($1,$2,$3,$4,$5,$6) as v',args))[0].v.reply.tenant_id).toBe(tenant);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);await db.exec('set role authenticated');
  await expect(db.exec('select * from public.whatsapp_pilot_authorizations')).rejects.toThrow();
  await expect(db.query('select public.whatsapp_channel_active($1,true)',[channel])).rejects.toThrow();
  await expect(db.exec("update public.whatsapp_channels set mode='test'")).rejects.toThrow();
 });
});
