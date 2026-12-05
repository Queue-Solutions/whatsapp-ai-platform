import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {handleManualReply,type ManualReplyRepository} from '../src/modules/admin/manual-reply';
import {SendError} from '../src/modules/whatsapp/sender';
const tenant='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',viewer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',agent='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const requestId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
describe('inbox PostgreSQL boundaries',()=>{
  let db:PGlite;let conversation:string;let channel:string;
  async function rows<T=Record<string,unknown>>(sql:string,args:unknown[]=[]){return(await db.query<T>(sql,args)).rows;}
  async function asUser(id:string){await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role authenticated');}
  async function mode(value:string,id=conversation){const [c]=await rows<{version:string}>('select updated_at::text as version from public.conversations where id=$1',[id]);return db.query('select public.set_conversation_mode($1,$2,$3)',[id,value,c?.version??new Date().toISOString()]);}
  async function resetContext(id=conversation,expected?:string){const [c]=await rows<{version:string}>('select updated_at::text as version from public.conversations where id=$1',[id]);return db.query('select public.reset_conversation_context($1,$2)',[id,expected??c?.version??new Date().toISOString()]);}
  async function manual(overrides:{actor?:string;id?:string;body?:string;phone?:string;allowed?:string[];conversation?:string}={}){
    return(await rows<{v:{state:string;reply?:{outbound_id:string}}}>('select public.prepare_manual_reply($1,$2,$3,$4,$5,$6) as v',[overrides.actor??owner,overrides.conversation??conversation,overrides.id??requestId,overrides.body??'Synthetic staff reply',overrides.phone??'9001',overrides.allowed??['201000000001']]))[0].v;
  }
  async function claim(){return(await rows<{id:string;lease_token:string;automation_epoch:number}>("select * from public.claim_message_job('9001')"))[0];}
  async function availability(scope:string,selected:string[]=[]){return db.query('select public.set_assistant_availability($1,$2,$3::uuid[])',[channel,scope,selected]);}
  beforeAll(async()=>{db=new PGlite();await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;`);
    for(const file of ['202609120001_foundation.sql','202609120002_bounded_ai.sql','202609130001_inbox.sql','202609150001_faq_deletion.sql','202609160001_inbox_attention.sql','202609170001_knowledge_gap_attention.sql','202609170002_contact_followup.sql','202609170003_bsuid.sql','202609170004_careers_blacklist.sql','202609220001_assistant_availability.sql','202609230001_conversation_controls.sql','202609240001_customer_resume.sql','202609240002_cancel_command.sql','202609280002_agent_context_reset.sql','202609300002_cancel_clears_attention.sql','202610040001_localized_cancel_command.sql','202610110001_skip_superseded_replies.sql','202610110002_continuous_ticket_assistant.sql','20261205140000_flag_toggle.sql'])await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
  });
  afterAll(async()=>{await db?.close();});
  beforeEach(async()=>{await db.exec('reset role;truncate public.tenants,auth.users cascade;');
    await db.query("insert into public.tenants(id,name,slug) values($1,'Development','development'),($2,'Other','other')",[tenant,other]);
    await db.query('insert into auth.users values($1),($2),($3)',[owner,viewer,agent]);
    await db.query("insert into public.tenant_memberships values($1,$2,'owner'),($1,$3,'viewer'),($1,$4,'agent')",[tenant,owner,viewer,agent]);
    await db.query("insert into public.whatsapp_channels(tenant_id,phone_number_id) values($1,'9001'),($2,'9002')",[tenant,other]);
    await db.exec("select public.ingest_whatsapp_message('9001','fixture','201000000001',null,now(),'text','Synthetic test question');select public.ingest_whatsapp_message('9002','other-fixture','201000000002',null,now(),'text','Other private fixture');");
    conversation=(await rows<{id:string}>('select id from public.conversations where tenant_id=$1',[tenant]))[0].id;
    channel=(await rows<{id:string}>("select id from public.whatsapp_channels where phone_number_id='9001'"))[0].id;
  });
  it('lets every signed-in tenant member control availability without exposing direct writes',async()=>{
    await asUser(viewer);await availability('off');
    expect((await rows<{assistant_scope:string}>('select assistant_scope from public.whatsapp_channels where id=$1',[channel]))[0].assistant_scope).toBe('off');
    expect(await rows('select id from public.assistant_availability_events')).toHaveLength(1);
    await expect(db.query("update public.whatsapp_channels set assistant_scope='all' where id=$1",[channel])).rejects.toThrow();
    await expect(availability('selected')).rejects.toThrow('Select at least one');
    await db.exec('reset role');const otherChannel=(await rows<{id:string}>("select id from public.whatsapp_channels where phone_number_id='9002'"))[0].id;
    await asUser(owner);await expect(db.query("select public.set_assistant_availability($1,'off',array[]::uuid[])",[otherChannel])).rejects.toThrow('access denied');
  });
  it('answers only selected chats and suppresses stale or disabled work before sending',async()=>{
    await asUser(viewer);await availability('selected',[conversation]);await db.exec('reset role');
    await db.exec("select public.ingest_whatsapp_message('9001','selected-new','201000000001',null,now(),'text','Selected chat');select public.ingest_whatsapp_message('9001','not-selected-new','201000000003',null,now(),'text','Other chat');");
    const job=await claim();
    expect((await rows<{provider_message_id:string}>('select provider_message_id from public.messages where id=(select inbound_message_id from public.message_jobs where id=$1)',[job.id]))[0].provider_message_id).toBe('selected-new');
    expect(await claim()).toBeUndefined();
    expect((await rows<{state:string;error_code:string}>("select j.state,j.error_code from public.message_jobs j join public.messages m on m.id=j.inbound_message_id where m.provider_message_id='not-selected-new'"))[0]).toEqual({state:'skipped',error_code:'assistant_availability_disabled'});
    await asUser(viewer);await availability('off',[conversation]);await db.exec('reset role');
    expect((await rows<{v:unknown}>("select public.prepare_message_reply($1,$2,'Suppressed reply') as v",[job.id,job.lease_token]))[0].v).toBeNull();
    expect(await rows("select id from public.messages where direction='outbound' and reply_to_message_id=(select inbound_message_id from public.message_jobs where id=$1)",[job.id])).toHaveLength(0);
  });
  it('limits reads and audited mode changes to the authenticated tenant and permitted roles',async()=>{
    await asUser(viewer);expect(await rows('select id from public.conversations')).toHaveLength(1);expect(await rows('select id from public.messages')).toHaveLength(1);
    await expect(mode('human')).rejects.toThrow('access denied');await expect(db.exec("update public.conversations set automation_mode='human'")).rejects.toThrow();
    await asUser(agent);await mode('human');expect(await rows('select id from public.conversation_events')).toHaveLength(1);
    await db.exec('reset role');const otherConversation=(await rows<{id:string}>('select id from public.conversations where tenant_id=$1',[other]))[0].id;
    await asUser(owner);await expect(mode('auto',otherConversation)).rejects.toThrow('access denied');await expect(db.query('select public.set_conversation_mode($1,$2,$3)',[conversation,'auto','2000-01-01'])).rejects.toThrow('changed');
    await mode('auto');expect(await rows('select id from public.conversation_events')).toHaveLength(2);
    await expect(db.exec('delete from public.conversation_events')).rejects.toThrow();await db.exec('set role anon');await expect(mode('human')).rejects.toThrow();
  });
  it('invalidates pending and in-flight generation across pause/resume while allowing new messages',async()=>{
    const old=await claim();await asUser(owner);await mode('human');await mode('auto');await db.exec('reset role');
    const result=await rows<{v:unknown}>("select public.prepare_ai_reply($1,$2,'Hi! How can I help you?','clarify','[]') as v",[old.id,old.lease_token]);expect(result[0].v).toBeNull();
    await asUser(owner);await mode('human');await db.exec('reset role');
    await db.exec("select public.ingest_whatsapp_message('9001','during-pause','201000000001',null,now(),'text','Synthetic waiting message')");
    await asUser(owner);await mode('auto');await db.exec('reset role');const waiting=await claim();
    expect((await rows<{v:unknown}>("select public.prepare_message_reply($1,$2,'Old reply') as v",[waiting.id,waiting.lease_token]))[0].v).toBeNull();
    await db.exec("select public.ingest_whatsapp_message('9001','after-resume','201000000001',null,now(),'text','Hi')");const fresh=await claim();expect(fresh.automation_epoch).toBe(4);
    expect((await rows<{v:unknown}>("select public.prepare_ai_reply($1,$2,'Hi! How can I help you?','clarify','[]') as v",[fresh.id,fresh.lease_token]))[0].v).not.toBeNull();
  });
  it('resets agent context without deleting the transcript and invalidates pre-reset work',async()=>{
    const old=await claim();
    await db.query("update public.conversations set automation_mode='human',attention_state='waiting',attention_reason='complaint',attention_summary='Old issue',attention_message_id=(select inbound_message_id from public.message_jobs where id=$2),attention_since=now(),is_complaint=true,followup_state='ready',followup_name='Maya Hassan',followup_phone='201012345678' where id=$1",[conversation,old.id]);
    const messageCount=(await rows<{count:number}>('select count(*)::int as count from public.messages where conversation_id=$1',[conversation]))[0].count;
    await asUser(owner);await resetContext();await db.exec('reset role');
    const reset=(await rows<{automation_mode:string;automation_epoch:number;context_reset_at:string|null;attention_state:string;attention_reason:string|null;attention_summary:string;is_complaint:boolean;followup_state:string;followup_name:string|null;followup_phone:string|null}>('select * from public.conversations where id=$1',[conversation]))[0];
    expect(reset).toMatchObject({automation_mode:'auto',automation_epoch:1,attention_state:'none',attention_reason:null,attention_summary:'',is_complaint:false,followup_state:'none',followup_name:null,followup_phone:null});
    expect(reset.context_reset_at).toBeTruthy();expect((await rows<{count:number}>('select count(*)::int as count from public.messages where conversation_id=$1',[conversation]))[0].count).toBe(messageCount);
    expect((await rows<{state:string;error_code:string}>('select state,error_code from public.message_jobs where id=$1',[old.id]))[0]).toEqual({state:'skipped',error_code:'agent_context_reset'});
    await expect(db.query("select public.prepare_ai_reply($1,$2,'Stale reply','clarify','[]')",[old.id,old.lease_token])).rejects.toThrow('lease');
    expect(await rows("select id from public.messages where direction='outbound'")).toHaveLength(0);
    expect(await rows("select id from public.conversation_events where event_type='agent_context_reset' and conversation_id=$1",[conversation])).toHaveLength(1);
    await db.exec("select public.ingest_whatsapp_message('9001','after-context-reset','201000000001',null,now(),'text','Fresh question')");
    const fresh=await claim();expect(fresh.automation_epoch).toBe(reset.automation_epoch);
  });
  it('restricts context reset to permitted tenant members and rejects stale versions',async()=>{
    await asUser(viewer);await expect(resetContext()).rejects.toThrow('access denied');
    await asUser(owner);await expect(resetContext(conversation,'2000-01-01')).rejects.toThrow('changed');
    await db.exec('reset role');const otherConversation=(await rows<{id:string}>('select id from public.conversations where tenant_id=$1',[other]))[0].id;
    await asUser(agent);await expect(resetContext(otherConversation)).rejects.toThrow('access denied');
    await db.exec('set role anon');await expect(db.query('select public.reset_conversation_context($1,now())',[conversation])).rejects.toThrow();
  });
  it('pauses a normal chat without manufacturing an issue and resumes it through the audited control',async()=>{
    const old=await claim();await asUser(owner);await attention('pause');
    expect((await rows('select attention_state,attention_reason,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'none',attention_reason:null,automation_mode:'human'});
    await db.exec('reset role');
    expect((await rows<{v:unknown}>("select public.prepare_ai_reply($1,$2,'Stale reply','clarify','[]') as v",[old.id,old.lease_token]))[0].v).toBeNull();
    await asUser(owner);await attention('resume');
    expect((await rows('select attention_state,attention_reason,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'none',attention_reason:null,automation_mode:'auto'});
    expect(await rows<{event_type:string}>('select event_type from public.conversation_events order by created_at,id')).toEqual([{event_type:'paused'},{event_type:'resumed'}]);
  });
  it('keeps source requirements for factual answers while allowing fixed nonfactual greetings',async()=>{
    const job=await claim();await expect(db.query("select public.prepare_ai_reply($1,$2,'Invented hours','answer','[]')",[job.id,job.lease_token])).rejects.toThrow('Ungrounded');
  });
  it('requires human mode, allowed test recipient, fresh service window and a permitted actor for manual sending',async()=>{
    await expect(manual()).rejects.toThrow('Pause');await asUser(owner);await mode('human');await db.exec('reset role');
    await expect(manual({actor:viewer})).rejects.toThrow('access denied');await expect(manual({phone:'9002'})).rejects.toThrow('Test guard');await expect(manual({allowed:[]})).rejects.toThrow('Test guard');
    await db.exec('set role authenticated');await expect(manual()).rejects.toThrow();await db.exec('reset role');
    await db.query("update public.conversations set last_inbound_at=now()-interval '24 hours' where id=$1",[conversation]);await expect(manual()).rejects.toThrow('window expired');
    expect(await rows('select id from public.manual_reply_requests')).toHaveLength(0);
  });
  it('durably deduplicates concurrent manual requests and rejects reuse with different content',async()=>{
    await asUser(owner);await mode('human');await db.exec('reset role');
    const results=await Promise.all([manual(),manual()]);expect(results.map(x=>x.state).sort()).toEqual(['new','sending']);
    expect(await rows('select id from public.manual_reply_requests')).toHaveLength(1);await expect(manual({body:'Changed draft'})).rejects.toThrow('identity conflict');
    await db.query("select public.finish_manual_reply($1,'needs_review',null,'network_outcome_unknown')",[requestId]);expect((await manual()).state).toBe('needs_review');
    expect((await rows<{delivery_status:string}>('select delivery_status from public.messages where id=(select outbound_id from public.manual_reply_requests)'))[0].delivery_status).toBe('needs_review');
  });
  it('preserves delivery receipts arriving before the manual send response',async()=>{
    await asUser(owner);await mode('human');await db.exec('reset role');await manual();
    await db.exec("select public.record_whatsapp_status('9001','manual-provider','delivered',now(),null)");
    await db.query("select public.finish_manual_reply($1,'sent','manual-provider',null)",[requestId]);
    await db.query("select public.finish_manual_reply($1,'failed',null,'late-error')",[requestId]);
    expect((await rows<{delivery_status:string}>('select delivery_status from public.messages where provider_message_id=\'manual-provider\''))[0].delivery_status).toBe('delivered');
  });
  async function attention(action:string,id=conversation){
    const [c]=await rows<{version:string}>('select updated_at::text as version from public.conversations where id=$1',[id]);
    return db.query('select public.manage_conversation_attention($1,$2,$3)',[id,action,c?.version??new Date().toISOString()]);
  }
  it('tracks a complaint and automatically returns the resolved chat to the assistant',async()=>{
    await asUser(owner);await attention('complaint');
    expect((await rows('select attention_state,is_complaint,automation_mode from public.conversations'))[0]).toMatchObject({attention_state:'waiting',is_complaint:true,automation_mode:'human'});
    await attention('reply');expect((await rows('select attention_state from public.conversations'))[0]).toMatchObject({attention_state:'in_progress'});
    await attention('resolve');expect((await rows('select attention_state,automation_mode,resolved_at from public.conversations'))[0]).toMatchObject({attention_state:'resolved',automation_mode:'auto',resolved_at:expect.anything()});
    await db.exec('reset role');await expect(manual()).rejects.toThrow('Pause');
    await asUser(owner);await attention('remove_complaint');
    expect((await rows('select is_complaint,attention_state,automation_mode from public.conversations'))[0]).toMatchObject({is_complaint:false,attention_state:'resolved',automation_mode:'auto'});
    expect(await rows('select id from public.conversation_events')).toHaveLength(4);
  });
  it('flags and unflags without touching the assistant switch or an in-progress personal reply',async()=>{
    const state=async()=>(await rows<Record<string,unknown>>('select attention_state,attention_reason,attention_summary,is_complaint,automation_mode from public.conversations where id=$1',[conversation]))[0];
    await asUser(owner);
    // Replying personally alone is not a flag.
    await attention('reply');expect(await state()).toMatchObject({attention_state:'in_progress',attention_reason:null,automation_mode:'human'});
    await db.exec('reset role');expect((await manual()).state).toBe('new');await asUser(owner);
    // Flagging while replying keeps the reply open; removing the flag keeps it open too.
    await attention('flag');expect(await state()).toMatchObject({attention_state:'in_progress',attention_reason:'manual',automation_mode:'human'});
    await attention('unflag');expect(await state()).toMatchObject({attention_state:'in_progress',attention_reason:null,attention_summary:'',is_complaint:false,automation_mode:'human'});
    await attention('resume');expect(await state()).toMatchObject({attention_state:'none',automation_mode:'auto'});
    // A flag pauses the assistant; removing it does not switch the assistant back on by itself.
    await attention('flag');expect(await state()).toMatchObject({attention_state:'waiting',attention_reason:'manual',automation_mode:'human'});
    await attention('unflag');expect(await state()).toMatchObject({attention_state:'none',attention_reason:null,automation_mode:'human'});
    // Customer-raised tickets and complaints clear the same way. The ticket's pending callback ends with it
    // (as on pause/resume), so the assistant never claims an open request; the transcript is kept.
    await db.exec('reset role');
    await db.query("update public.conversations set attention_state='waiting',attention_reason='complaint',attention_summary='Synthetic complaint',is_complaint=true,followup_state='ready',followup_name='Synthetic Name',followup_phone='201000000009' where id=$1",[conversation]);
    const before=(await rows<{count:number}>('select count(*)::int as count from public.messages where conversation_id=$1',[conversation]))[0].count;
    await asUser(owner);await attention('unflag');
    expect(await state()).toMatchObject({attention_state:'none',attention_reason:null,is_complaint:false,automation_mode:'human'});
    await db.exec('reset role');
    expect((await rows('select followup_state,followup_name from public.conversations where id=$1',[conversation]))[0]).toEqual({followup_state:'none',followup_name:null});
    expect((await rows<{count:number}>('select count(*)::int as count from public.messages where conversation_id=$1',[conversation]))[0].count).toBe(before);
    // Removing a flag that is not there records nothing.
    const events=(await rows('select id from public.conversation_events where conversation_id=$1',[conversation])).length;
    await asUser(owner);await attention('unflag');await db.exec('reset role');
    expect(await rows('select id from public.conversation_events where conversation_id=$1',[conversation])).toHaveLength(events);
    expect(await rows("select id from public.conversation_events where event_type='unflagged'")).toHaveLength(3);
    // Viewers, other tenants and anonymous callers cannot remove flags.
    await asUser(viewer);await expect(attention('unflag')).rejects.toThrow('access denied');
    await db.exec('reset role');const otherId=(await rows<{id:string}>('select id from public.conversations where tenant_id=$1',[other]))[0].id;
    await asUser(owner);await expect(attention('unflag',otherId)).rejects.toThrow('access denied');
    await db.exec('set role anon');await expect(db.query("select public.manage_conversation_attention($1,'unflag',now())",[conversation])).rejects.toThrow();
    await db.exec('reset role');
  });
  it('does not resurrect a resolved reason when replying personally again',async()=>{
    await asUser(owner);await attention('complaint');await attention('resolve');await attention('reply');
    expect((await rows('select attention_state,attention_reason,attention_summary from public.conversations where id=$1',[conversation]))[0]).toEqual({attention_state:'in_progress',attention_reason:null,attention_summary:''});
    await db.exec('reset role');
  });
  it('treats former cancellation words as ordinary messages and keeps the active ticket intact',async()=>{
    await db.query("update public.conversations set automation_mode='auto',attention_state='waiting',attention_reason='complaint',attention_summary='Active complaint',is_complaint=true,followup_state='ready',followup_name='Emad',followup_phone='201116657662' where id=$1",[conversation]);
    await db.query("select public.ingest_moderated_message('9001','english-cancel','201000000001',null,now(),'text','Cancel',null,null,null)");
    await db.query("select public.ingest_moderated_message('9001','arabic-cancel','201000000001',null,now(),'text','الغاء',null,null,null)");
    expect((await rows('select automation_mode,attention_state,attention_reason,is_complaint,followup_state,followup_name,followup_phone from public.conversations where id=$1',[conversation]))[0]).toMatchObject({
      automation_mode:'auto',attention_state:'waiting',attention_reason:'complaint',is_complaint:true,followup_state:'ready',followup_name:'Emad',followup_phone:'201116657662',
    });
    expect(await rows("select j.id from public.message_jobs j join public.messages m on m.id=j.inbound_message_id where m.provider_message_id in ('english-cancel','arabic-cancel') and j.state='pending'")).toHaveLength(2);
    expect(await rows("select column_name from information_schema.columns where table_schema='public' and table_name='message_jobs' and column_name='customer_resume'")).toHaveLength(0);
    expect(await rows("select id from public.conversation_events where event_type='customer_resumed' and conversation_id=$1",[conversation])).toHaveLength(0);
  });
  it('denies attention edits by viewers, anonymous callers and other tenants, including stale requests',async()=>{
    await db.exec('reset role');const id=(await rows<{id:string}>('select id from public.conversations where tenant_id=$1',[other]))[0].id;
    await asUser(viewer);await expect(attention('complaint')).rejects.toThrow('access denied');
    await asUser(owner);await expect(attention('resolve',id)).rejects.toThrow('access denied');
    await expect(db.query("select public.manage_conversation_attention($1,'resolve','2000-01-01')",[conversation])).rejects.toThrow('changed');
    await expect(attention('invented')).rejects.toThrow('Invalid');
    await expect(db.exec("update public.conversations set is_complaint=true")).rejects.toThrow();
    await db.exec('set role anon');await expect(db.query("select public.manage_conversation_attention($1,'flag',now())",[conversation])).rejects.toThrow();
    await db.exec('reset role');expect(await rows("select id from public.conversations where attention_state<>'none'")).toHaveLength(0);
  });
  it('keeps a resolved conversation automatic and does not recreate an issue for ordinary inbound messages',async()=>{
    await asUser(owner);await attention('complaint');await attention('resolve');await db.exec('reset role');
    await db.exec("select public.ingest_whatsapp_message('9001','fixture','201000000001',null,now(),'text','Duplicate')");
    expect((await rows('select attention_state from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'resolved'});
    await db.exec("select public.ingest_whatsapp_message('9001','old-delayed','201000000001',null,now()-interval '1 day','text','Old delayed message')");
    expect((await rows('select attention_state from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'resolved'});
    await db.exec("select public.ingest_whatsapp_message('9001','follow-up','201000000001',null,now(),'text','I still need help')");
    expect((await rows('select attention_state,attention_reason,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'resolved',attention_reason:'complaint',automation_mode:'auto'});
    await db.exec("select public.ingest_whatsapp_message('9001','follow-up','201000000001',null,now(),'text','Redelivery')");
    expect((await rows('select attention_state from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'resolved'});
    expect(await rows("select id from public.conversation_events where event_type='customer_follow_up'")).toHaveLength(0);
  });
  it('atomically flags automatic complaints, pauses future jobs and preserves the queue when acknowledgment delivery is uncertain',async()=>{
    const job=await claim();
    const reply=(await rows<{v:unknown}>("select public.prepare_inbox_reply($1,$2,'I will pause automated replies.','handoff','[]','complaint') as v",[job.id,job.lease_token]))[0].v;
    expect(reply).not.toBeNull();
    expect((await rows('select attention_state,is_complaint,automation_mode,automation_epoch from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'waiting',is_complaint:true,automation_mode:'human',automation_epoch:1});
    await db.query("select public.fail_message_job($1,$2,'needs_review','network_outcome_unknown')",[job.id,job.lease_token]);
    expect((await rows('select attention_state from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'waiting'});
    await expect(db.query("select public.prepare_inbox_reply($1,$2,'Again','handoff','[]','complaint')",[job.id,job.lease_token])).rejects.toThrow('lease');
    expect(await rows("select id from public.conversation_events where event_type='complaint'")).toHaveLength(1);
    expect(await rows("select id from public.conversations where tenant_id=$1 and attention_state<>'none'",[other])).toHaveLength(0);
  });
  it('does not create attention cases from stale work after personal takeover or resume',async()=>{
    const job=await claim();await asUser(owner);await attention('reply');await attention('resume');await db.exec('reset role');
    expect((await rows<{v:unknown}>("select public.prepare_inbox_reply($1,$2,'Old complaint','handoff','[]','complaint') as v",[job.id,job.lease_token]))[0].v).toBeNull();
    expect((await rows('select attention_state,is_complaint from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'none',is_complaint:false});
  });
  async function gap(job:Awaited<ReturnType<typeof claim>>,reason='missing_business_information',action='unavailable'){
    return (await rows<{v:unknown}>("select public.prepare_inbox_reply($1,$2,'This needs the owner’s review.',$3,'[]',$4,'Parking availability is not confirmed in the available sources.') as v",[job.id,job.lease_token,action,reason]))[0].v;
  }
  async function newMessage(id:string){
    const sending=await rows<{id:string;lease_token:string}>("select j.id,j.lease_token from public.message_jobs j join public.messages m on m.id=j.inbound_message_id where m.conversation_id=$1 and j.state='sending'",[conversation]);
    for(const job of sending)await db.query('select public.complete_message_job($1,$2,$3)',[job.id,job.lease_token,'sent-'+job.id]);
    await db.query("select public.ingest_whatsapp_message('9001',$1,'201000000001',null,now(),'text','Another fictional business question')",[id]);return claim();}
  async function contact(job:Awaited<ReturnType<typeof claim>>,details:Record<string,unknown>,reason='complaint'){
    return (await rows<{v:{recipient:string}|null}>("select public.prepare_followup_reply($1,$2,'Synthetic contact reply',$3,'[]',$4,'The customer needs help with a damaged item.',$5) as v",
      [job.id,job.lease_token,details.state==='collecting'?'clarify':'handoff',reason,JSON.stringify(details)]))[0].v;
  }
  it('collects contact details atomically, keeps the original issue and destination, and leaves the assistant active',async()=>{
    const job=await claim();
    expect(await contact(job,{state:'collecting',name:null,phone:null})).toMatchObject({recipient:'201000000001'});
    const [original]=await rows('select * from public.conversations where id=$1',[conversation]);
    expect(original).toMatchObject({followup_state:'collecting',automation_mode:'auto',attention_reason:'complaint',is_complaint:true});
    await contact(await newMessage('name'),{state:'collecting',name:'Maya Hassan',phone:null});
    const last=await newMessage('phone');
    expect(await contact(last,{state:'ready',name:'Maya Hassan',phone:'201012345678'})).toMatchObject({recipient:'201000000001'});
    expect((await rows('select * from public.conversations where id=$1',[conversation]))[0]).toMatchObject({
      followup_state:'ready',followup_name:'Maya Hassan',followup_phone:'201012345678',automation_mode:'auto',automation_epoch:1,
      attention_state:'waiting',attention_message_id:original.attention_message_id,attention_since:original.attention_since});
    await db.query("select public.fail_message_job($1,$2,'needs_review','network_outcome_unknown')",[last.id,last.lease_token]);
    await expect(contact(last,{state:'ready',name:'Maya Hassan',phone:'201012345678'})).rejects.toThrow('lease');
    expect(await rows("select id from public.conversation_events where event_type='complaint'")).toHaveLength(1);
    expect((await rows('select followup_state from public.conversations where tenant_id=$1',[other]))[0]).toMatchObject({followup_state:'none'});
    await asUser(viewer);expect(await rows('select followup_name from public.conversations')).toEqual([{followup_name:'Maya Hassan'}]);
    await expect(contact(last,{state:'collecting',name:'Intruder',phone:null})).rejects.toThrow();
  });
  it('rejects incomplete callback acknowledgments and stale contact collection after takeover',async()=>{
    const job=await claim();await expect(contact(job,{state:'ready',name:'Maya',phone:null})).rejects.toThrow('Invalid follow-up');
    expect(await rows("select id from public.messages where direction='outbound'")).toHaveLength(0);
    await asUser(owner);await attention('reply');await db.exec('reset role');
    expect(await contact(job,{state:'collecting',name:'Maya',phone:null})).toBeNull();
    expect((await rows('select followup_state,followup_name from public.conversations where id=$1',[conversation]))[0]).toMatchObject({followup_state:'none',followup_name:null});
  });
  it('preserves collected details for a known answer, prioritizes new complaints and clears collection on resolution/resume',async()=>{
    await contact(await claim(),{state:'collecting',name:'Maya',phone:null},'missing_business_information');
    const [gapCase]=await rows('select attention_message_id from public.conversations where id=$1',[conversation]);
    const known=await newMessage('known-during-collection');
    await db.query("select public.prepare_followup_reply($1,$2,'Hello','clarify','[]','social_greeting',null,null)",[known.id,known.lease_token]);
    expect((await rows('select followup_state,followup_name from public.conversations where id=$1',[conversation]))[0]).toMatchObject({followup_state:'collecting',followup_name:'Maya'});
    await contact(await newMessage('new-complaint'),{state:'collecting',name:'Maya',phone:null});
    const [complaintCase]=await rows('select attention_reason,attention_message_id from public.conversations where id=$1',[conversation]);
    expect(complaintCase.attention_reason).toBe('complaint');expect(complaintCase.attention_message_id).not.toBe(gapCase.attention_message_id);
    await asUser(owner);await attention('resolve');
    expect((await rows('select followup_state from public.conversations where id=$1',[conversation]))[0]).toMatchObject({followup_state:'none'});
    await attention('resume');
    expect((await rows('select followup_state,followup_name,followup_phone from public.conversations where id=$1',[conversation]))[0]).toMatchObject({followup_state:'none',followup_name:null,followup_phone:null});
  });
  it('keeps declined contact requests visible without disabling the assistant',async()=>{
    await contact(await claim(),{state:'declined',name:null,phone:null},'human_requested');
    expect((await rows('select followup_state,attention_state,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({followup_state:'declined',attention_state:'waiting',automation_mode:'auto'});
  });
  it('flags a missing answer without pausing, retains the original message, and allows a later known reply',async()=>{
    const job=await claim();expect(await gap(job)).not.toBeNull();
    const [c]=await rows<{attention_message_id:string;attention_since:string}>("select * from public.conversations where id=$1",[conversation]);
    expect(c).toMatchObject({attention_state:'waiting',attention_reason:'knowledge_gap',automation_mode:'auto',automation_epoch:0,attention_summary:'Parking availability is not confirmed in the available sources.'});
    expect(await rows("select id from public.messages where id=$1 and direction='inbound' and conversation_id=$2",[c.attention_message_id,conversation])).toHaveLength(1);
    await db.query("select public.fail_message_job($1,$2,'needs_review','network_outcome_unknown')",[job.id,job.lease_token]);
    await expect(gap(job)).rejects.toThrow('lease');
    await db.exec("select public.ingest_whatsapp_message('9001','fixture','201000000001',null,now(),'text','Duplicate')");
    expect(await rows("select id from public.conversation_events where event_type='knowledge_gap'")).toHaveLength(1);
    const known=await newMessage('known');expect(await gap(known,'social_greeting','clarify')).not.toBeNull();
    expect((await rows('select attention_state,attention_message_id,attention_since from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'waiting',attention_message_id:c.attention_message_id,attention_since:c.attention_since});
    const next=await newMessage('second-gap');expect(await gap(next)).not.toBeNull();
    expect((await rows('select attention_since from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_since:c.attention_since});
    expect(await rows("select id from public.conversations where tenant_id=$1 and attention_state<>'none'",[other])).toHaveLength(0);
  });
  it('resolves an automatic knowledge review without pausing and reopens only for another missing answer',async()=>{
    await gap(await claim());await asUser(owner);await attention('resolve');await db.exec('reset role');
    expect((await rows('select attention_state,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'resolved',automation_mode:'auto'});
    await gap(await newMessage('known-after-resolution'),'social_greeting','clarify');
    expect((await rows('select attention_state,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'resolved',automation_mode:'auto'});
    await gap(await newMessage('missing-again'));
    expect((await rows('select attention_state,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'waiting',automation_mode:'auto'});
    await asUser(owner);await attention('reply');await attention('resolve');
    expect((await rows('select attention_state,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'resolved',automation_mode:'auto'});
  });
  it('does not turn technical failures, clarification or off-topic answers into knowledge gaps',async()=>{
    for(const [i,reason] of ['openai_http_401','ai_budget_exhausted','knowledge_unavailable','answer_not_supported','knowledge_selection_empty'].entries()){
      await gap(i===0?await claim():await newMessage('technical-'+i),reason);
    }
    expect(await rows("select id from public.conversation_events where event_type='knowledge_gap'")).toHaveLength(0);
    expect((await rows('select attention_state from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_state:'none'});
  });
  it('preserves takeover priority and blocks stale, browser and cross-tenant gap writes',async()=>{
    const job=await claim();await asUser(owner);await attention('complaint');
    await expect(gap(job)).rejects.toThrow();await db.exec('reset role');
    expect(await gap(job)).toBeNull();
    expect((await rows('select attention_reason,automation_mode from public.conversations where id=$1',[conversation]))[0]).toMatchObject({attention_reason:'complaint',automation_mode:'human'});
    const foreignMessage=(await rows<{id:string}>('select id from public.messages where tenant_id=$1',[other]))[0].id;
    await expect(db.query('update public.conversations set attention_message_id=$1 where id=$2',[foreignMessage,conversation])).rejects.toThrow();
    expect(await rows("select id from public.conversation_events where event_type='knowledge_gap'")).toHaveLength(0);
  });
  it('marks abandoned manual intents uncertain without retrying them',async()=>{
    await asUser(owner);await mode('human');await db.exec('reset role');await manual();await db.exec("update public.manual_reply_requests set created_at=now()-interval '3 minutes';select public.expire_manual_replies();");
    expect((await manual()).state).toBe('needs_review');expect(await rows("select id from public.messages where delivery_status='needs_review'")).toHaveLength(1);
  });
});

describe('manual reply HTTP boundary',()=>{
  const input={conversationId:tenant,requestId,text:'Synthetic reply'};
  const request=(body:unknown=input,auth=true)=>new Request('https://test/api/dashboard/reply',{method:'POST',headers:auth?{Authorization:'Bearer fake-test-session'}:{},body:JSON.stringify(body)});
  const prepared={outbound_id:'out',phone_number_id:'9001',recipient:'201000000001',body:'Synthetic reply'};
  it('authenticates before constructing privileged services and rejects body overrides',async()=>{
    const services=vi.fn();const authenticate=vi.fn(async()=>owner);
    expect((await handleManualReply(request(input,false),{authenticate,services})).status).toBe(401);expect(authenticate).not.toHaveBeenCalled();
    expect((await handleManualReply(request({...input,tenantId:other}),{authenticate,services})).status).toBe(400);expect(services).not.toHaveBeenCalled();
  });
  it('never resends an existing durable intent',async()=>{
    const sender={send:vi.fn()};const repository={prepare:vi.fn(async()=>({state:'needs_review' as const})),finish:vi.fn()};
    const response=await handleManualReply(request(),{authenticate:async()=>owner,services:()=>({repository,sender})});
    expect(await response.json()).toEqual({state:'needs_review'});expect(sender.send).not.toHaveBeenCalled();
  });
  it('records network and commit uncertainty without automatic send retries',async()=>{
    for(const error of [new SendError(true,'network_outcome_unknown'),new Error('private provider detail')]){
      const repository:ManualReplyRepository={prepare:vi.fn(async()=>({state:'new' as const,reply:prepared})),finish:vi.fn()};const sender={send:vi.fn().mockRejectedValue(error)};
      const response=await handleManualReply(request(),{authenticate:async()=>owner,services:()=>({repository,sender})});expect(await response.json()).toEqual({state:'needs_review'});expect(sender.send).toHaveBeenCalledOnce();expect(repository.finish).toHaveBeenCalledWith(requestId,'needs_review',null,expect.any(String));
    }
    const finish=vi.fn().mockRejectedValue(new Error('DB unavailable'));const send=vi.fn().mockResolvedValue('provider');
    const response=await handleManualReply(request(),{authenticate:async()=>owner,services:()=>({repository:{prepare:async()=>({state:'new',reply:prepared}),finish},sender:{send}})});
    expect(await response.json()).toEqual({state:'needs_review'});expect(send).toHaveBeenCalledOnce();
  });
});

import {InboxRepository,waitingLabel,conversationAssistantEnabled,conversationHasActiveIssue,conversationFlagged,conversationStateLabel} from '../src/modules/admin/inbox';
import type {SupabaseClient} from '@supabase/supabase-js';
describe('inbox query scope',()=>{
  it('treats only a ticket with a reason as flagged',()=>{
    expect(conversationFlagged({attention_state:'in_progress',attention_reason:null})).toBe(false);
    for(const reason of ['manual','complaint','human_requested','knowledge_gap'])for(const state of ['waiting','in_progress'] as const)expect(conversationFlagged({attention_state:state,attention_reason:reason})).toBe(true);
    for(const state of ['none','resolved'] as const)expect(conversationFlagged({attention_state:state,attention_reason:'manual'})).toBe(false);
  });
  it('labels review status independently of assistant mode',()=>{
    expect(conversationStateLabel({attention_state:'waiting',automation_mode:'auto'})).toBe('Needs review · Assistant on');
    expect(conversationStateLabel({attention_state:'resolved',automation_mode:'auto'})).toBe('Assistant on');
    expect(conversationStateLabel({attention_state:'resolved',automation_mode:'human'})).toBe('Assistant paused');
    expect(conversationHasActiveIssue({attention_state:'resolved'} as never)).toBe(false);
  });
  it('shows issue controls only while attention is actively waiting or in progress',()=>{
    expect(conversationHasActiveIssue({attention_state:'none'})).toBe(false);
    expect(conversationHasActiveIssue({attention_state:'waiting'})).toBe(true);
    expect(conversationHasActiveIssue({attention_state:'in_progress'})).toBe(true);
    expect(conversationHasActiveIssue({attention_state:'resolved'})).toBe(false);
  });
  it('reflects master availability in every conversation label',()=>{
    const conversation={id:'chat-1',attention_state:'none' as const,automation_mode:'auto' as const};
    const off={channelId:'channel',scope:'off' as const,selectedConversationIds:[],approvedRecipients:[]};
    expect(conversationStateLabel(conversation,off)).toBe('Assistant off');
    expect(conversationAssistantEnabled(conversation,off)).toBe(false);
    expect(conversationStateLabel(conversation,{channelId:'channel',scope:'all',selectedConversationIds:[],approvedRecipients:[]})).toBe('Assistant on');
    expect(conversationStateLabel(conversation,{channelId:'channel',scope:'selected',selectedConversationIds:['chat-1'],approvedRecipients:[]})).toBe('Assistant on');
    expect(conversationStateLabel(conversation,{channelId:'channel',scope:'selected',selectedConversationIds:['chat-2'],approvedRecipients:[]})).toBe('Assistant off');
  });
  it('loads the exact unanswered message within the authenticated tenant and conversation',async()=>{
    const q={select:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn().mockResolvedValue({data:null,error:null})};
    q.select.mockReturnValue(q);q.eq.mockReturnValue(q);
    await new InboxRepository({from:()=>q} as unknown as SupabaseClient).attentionMessage(tenant,'conversation','message');
    expect(q.eq.mock.calls).toEqual([['tenant_id',tenant],['conversation_id','conversation'],['id','message'],['direction','inbound']]);
  });
  it('filters and orders waiting cases in the database before limiting results',async()=>{
    const q={select:vi.fn(),eq:vi.fn(),in:vi.fn(),order:vi.fn(),limit:vi.fn().mockResolvedValue({data:[],error:null})};
    for(const fn of [q.select,q.eq,q.in,q.order])fn.mockReturnValue(q);
    const db={from:vi.fn(()=>q)} as unknown as SupabaseClient;
    await new InboxRepository(db).conversations(tenant,'attention',100);
    expect(q.eq).toHaveBeenCalledWith('tenant_id',tenant);expect(q.in).toHaveBeenCalledWith('attention_state',['waiting','in_progress']);
    expect(q.order).toHaveBeenCalledWith('attention_since',{ascending:true});expect(q.limit).toHaveBeenCalledWith(100);
    await new InboxRepository(db).conversations(tenant,'complaints');expect(q.eq).toHaveBeenCalledWith('is_complaint',true);
    await new InboxRepository(db).conversations(tenant,'resolved');expect(q.eq).toHaveBeenCalledWith('attention_state','resolved');
  });
  it('counts all matching tenant rows without fetching message bodies or limiting the count',async()=>{
    const q={select:vi.fn(),eq:vi.fn(),in:vi.fn(),then:(resolve:(value:unknown)=>unknown)=>Promise.resolve({count:63,error:null}).then(resolve)};
    for(const fn of [q.select,q.eq,q.in])fn.mockReturnValue(q);
    const db={from:()=>q} as unknown as SupabaseClient;
    expect(await new InboxRepository(db).counts(tenant)).toEqual({all:63,attention:63,complaints:63,resolved:63});
    expect(q.select).toHaveBeenCalledWith('id',{count:'exact',head:true});expect(q.eq).toHaveBeenCalledWith('tenant_id',tenant);
  });
  it('keeps long waiting times visible and never shows negative waiting times',()=>{
    expect(waitingLabel('2026-09-16T10:00:00Z',Date.parse('2026-09-18T11:00:00Z'))).toBe('Waiting 2d 1h');
    expect(waitingLabel('2026-09-16T10:00:00Z',Date.parse('2026-09-16T09:59:00Z'))).toBe('Waiting just now');
  });
});

describe('approved tester display',()=>{
  it('shows the saved name, else the WhatsApp profile name of the linked chat, never a placeholder name',async()=>{
    const {recipientName,egyptMobileDigits}=await import('../src/modules/admin/inbox');
    const chats=[{id:'c1',name:'Mariam Adel'},{id:'c2',name:'WhatsApp customer'}];
    expect(recipientName({displayName:'Ziad',conversationId:'c1'},chats)).toBe('Ziad');
    expect(recipientName({displayName:null,conversationId:'c1'},chats)).toBe('Mariam Adel');
    expect(recipientName({displayName:null,conversationId:'c2'},chats)).toBe('Approved tester');
    expect(recipientName({displayName:null,conversationId:null},chats)).toBe('Approved tester');
    for(const value of ['01012345678','+201012345678','00201012345678','٠١٠١٢٣٤٥٦٧٨'])expect(egyptMobileDigits(value)).toBe('201012345678');
    expect(egyptMobileDigits('12345')).toBe('');
  });
});
