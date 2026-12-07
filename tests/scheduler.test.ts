import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Exercise the real scheduler SQL with local stand-ins for hosted extensions.
// Actual cron execution and HTTP delivery still require hosted verification.
const setup = readFileSync('supabase/operations/configure-worker.sql','utf8')
  .replace(/^create extension.*;$/gm,'');
const pilotSetup=readFileSync('supabase/operations/configure-pilot-worker.sql','utf8').replace(/^create extension.*;$/gm,'');
const tenant='11111111-1111-4111-8111-111111111111';
let db:PGlite;
beforeEach(async()=>{
  db=new PGlite();
  await db.exec(`
    create schema vault; create schema cron; create schema net;
    create table vault.decrypted_secrets(name text primary key,decrypted_secret text);
    create table cron.job(jobname text primary key, schedule text, command text);
    create function cron.schedule(text,text,text) returns bigint language plpgsql as $$
    begin insert into cron.job values($1,$2,$3) on conflict(jobname) do update
      set schedule=excluded.schedule,command=excluded.command; return 1; end; $$;
    create table net.requests(id bigint generated always as identity,url text,headers jsonb,body jsonb,timeout integer);
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
      returns bigint language plpgsql as $$ declare result bigint; begin
      insert into net.requests(url,headers,body,timeout) values($1,$2,$3,$4) returning id into result; return result; end; $$;
    create table public.whatsapp_channels(id text,tenant_id uuid,mode text);
    create table public.messages(id text,tenant_id uuid,channel_id text);
    create table public.message_jobs(inbound_message_id text,tenant_id uuid,state text,leased_until timestamptz);
  `);
});
afterEach(async()=>{await db.close();});
async function config(){
  await db.query('insert into vault.decrypted_secrets values ($1,$2),($3,$4)',[
    'queue_dev_worker_url','https://example-dev.vercel.app/api/internal/process-messages',
    'queue_dev_worker_secret','unit-test-only-worker-secret-1234567890']);
}
async function work(state:string,expired=false,owner=tenant){
  const id=crypto.randomUUID();
  await db.query('insert into whatsapp_channels values($1,$2,$3)',[id,owner,'test']);
  await db.query('insert into messages values($1,$2,$3)',[id,owner,id]);
  await db.query('insert into message_jobs values($1,$2,$3,$4)',[id,owner,state,new Date(Date.now()+(expired?-60000:60000)).toISOString()]);
}
async function tick(){
  const {rows}=await db.query<{command:string}>('select command from cron.job');
  await db.exec(rows[0].command);
}
describe('Supabase recovery scheduling',()=>{
  it('requires a configured HTTPS worker and secret before scheduling',async()=>{
    await expect(db.exec(setup)).rejects.toThrow('Configure the deployed Vercel worker URL');
    await db.exec('rollback');await config();
    await db.query('update vault.decrypted_secrets set decrypted_secret=$1 where name=$2',['https://unexpected.example/worker','queue_dev_worker_url']);
    await expect(db.exec(setup)).rejects.toThrow('Configure the deployed Vercel worker URL');
  });
  it('updates one named job and sends no credentials or requests while idle',async()=>{
    await config();await db.exec(setup);await db.exec(setup);
    const {rows}=await db.query<{command:string}>('select command from cron.job');
    expect(rows).toHaveLength(1);expect(rows[0].command).not.toContain('unit-test-only-worker-secret');
    for(const state of ['completed','failed','needs_review','skipped','processing','sending'])await work(state);
    await work('pending',false,'22222222-2222-4222-8222-222222222222');
    await tick();expect((await db.query('select * from net.requests')).rows).toHaveLength(0);
    await work('pending');await tick();
    const requests=await db.query<{url:string;headers:Record<string,string>;timeout:number}>('select url,headers,timeout from net.requests');
    expect(requests.rows).toHaveLength(1);
    expect(requests.rows[0]).toMatchObject({url:'https://example-dev.vercel.app/api/internal/process-messages',headers:{Authorization:'Bearer unit-test-only-worker-secret-1234567890'},timeout:55000});
  });
  it('wakes the existing worker for expired leases so recovery policy remains centralized',async()=>{
    await config();await db.exec(setup);await work('sending',true);await tick();
    expect((await db.query('select * from net.requests')).rows).toHaveLength(1);
    expect((await db.query<{state:string}>('select state from message_jobs')).rows[0].state).toBe('sending');
  });
});

describe('separate pilot recovery schedule',()=>{
  async function pilotConfig(){
    await db.exec(`alter table public.whatsapp_channels add column enabled boolean default false,add column assistant_scope text default 'off';
      create table public.whatsapp_pilot_authorizations(channel_id text,tenant_id uuid,approved_at timestamptz,sending_enabled boolean default false);
      create table public.list_exports(state text,next_attempt_at timestamptz,leased_until timestamptz);`);
    await db.query('insert into vault.decrypted_secrets values($1,$2),($3,$4)',[
      'queue_pilot_worker_url','https://example-pilot.vercel.app/api/internal/process-messages?channel=pilot',
      'queue_pilot_worker_secret','synthetic-pilot-worker-secret-1234567890']);
  }
  it('uses a different named job and validates its pilot URL without altering the dev schedule',async()=>{
    await config();await db.exec(setup);await pilotConfig();await db.exec(pilotSetup);
    const jobs=(await db.query<{jobname:string;command:string}>('select jobname,command from cron.job order by jobname')).rows;
    expect(jobs.map(j=>j.jobname)).toEqual(['queue-dev-message-recovery','queue-pilot-message-recovery']);
    expect(jobs[1].command).not.toContain('synthetic-pilot-worker-secret');
    await db.query("update vault.decrypted_secrets set decrypted_secret='https://example-pilot.vercel.app/api/internal/process-messages' where name='queue_pilot_worker_url'");
    await expect(db.exec(pilotSetup)).rejects.toThrow('pilot worker URL');
  });
  it('wakes only for approved pilot work and recovers expired sends even when sending is disabled',async()=>{
    await pilotConfig();await db.exec(pilotSetup);
    const tickPilot=async()=>{await db.exec((await db.query<{command:string}>("select command from cron.job where jobname='queue-pilot-message-recovery'")).rows[0].command);};
    await work('pending');await tickPilot();expect((await db.query('select * from net.requests')).rows).toHaveLength(0);
    await db.exec("update whatsapp_channels set mode='pilot',enabled=true,assistant_scope='selected'");
    await tickPilot();expect((await db.query('select * from net.requests')).rows).toHaveLength(0);
    await db.exec('insert into whatsapp_pilot_authorizations select id,tenant_id,now(),false from whatsapp_channels');
    await tickPilot();expect((await db.query('select * from net.requests')).rows).toHaveLength(0);
    await db.exec("update message_jobs set state='sending',leased_until=now()-interval '1 minute';update whatsapp_channels set enabled=false");
    await tickPilot();expect((await db.query('select * from net.requests')).rows).toHaveLength(1);
  });
  it('wakes for Microsoft List rows that are due or whose lease ran out, and stays idle otherwise',async()=>{
    await pilotConfig();await db.exec(pilotSetup);
    const tickPilot=async()=>{await db.exec((await db.query<{command:string}>("select command from cron.job where jobname='queue-pilot-message-recovery'")).rows[0].command);};
    const requests=async()=>(await db.query('select * from net.requests')).rows.length;
    await db.exec(`insert into list_exports values('pending',now()+interval '5 minutes',null),('sending',now(),now()+interval '1 minute'),
      ('sent',now(),null),('failed',now(),null),('needs_review',now(),null)`);
    await tickPilot();expect(await requests()).toBe(0);
    await db.exec("update list_exports set next_attempt_at=now()-interval '1 second' where state='pending'");
    await tickPilot();expect(await requests()).toBe(1);
    await db.exec("delete from list_exports where state='pending';update list_exports set leased_until=now()-interval '1 second' where state='sending'");
    await tickPilot();expect(await requests()).toBe(2);
  });
});
