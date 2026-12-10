import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';

const tenant='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',admin='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',agent='cccccccc-cccc-4ccc-8ccc-cccccccccccc',viewer='dddddddd-dddd-4ddd-8ddd-dddddddddddd',outsider='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const channel='40000000-0000-4000-8000-000000000001',otherChannel='40000000-0000-4000-8000-000000000002',customer='10000000-0000-4000-8000-000000000001';

describe('dashboard roles in the database',()=>{
  let db:PGlite;
  async function as<T>(user:string,sql:string,args:unknown[]=[]){
    await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);await db.exec('set role authenticated');
    try{return (await db.query<T>(sql,args)).rows;}finally{await db.exec('reset role');}
  }
  const analytics=(user:string,t=tenant)=>as(user,"select public.get_chat_analytics($1,'2026-09-01T00:00:00Z','2026-10-01T00:00:00Z','day') value",[t]);
  const recommendations=(user:string)=>as(user,'select public.get_ai_recommendations($1) value',[tenant]);
  const availability=(user:string,c=channel)=>as(user,"select public.set_assistant_availability($1,'off',array[]::uuid[])",[c]);
  const review=(user:string,t=tenant)=>as(user,"select public.review_blacklist($1,$2,'removed',1)",[t,customer]);
  beforeAll(async()=>{db=new PGlite();await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");for(const file of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));});
  afterAll(async()=>{await db.close();});
  beforeEach(async()=>{
    await db.exec('reset role;truncate public.tenants,auth.users cascade;');
    await db.query("insert into public.tenants(id,name,slug) values($1,'Demo','demo'),($2,'Other','other')",[tenant,other]);
    await db.query("insert into public.whatsapp_channels(id,tenant_id,phone_number_id) values($1,$2,'9001'),($3,$4,'9002')",[channel,tenant,otherChannel,other]);
    await db.query('insert into auth.users values($1),($2),($3),($4),($5)',[owner,admin,agent,viewer,outsider]);
    await db.query("insert into public.tenant_memberships values($1,$2,'owner'),($1,$3,'admin'),($1,$4,'agent'),($1,$5,'viewer'),($6,$7,'owner')",[tenant,owner,admin,agent,viewer,other,outsider]);
  });
  it('keeps analytics and AI recommendations for owners and admins',async()=>{
    for(const user of [owner,admin]){expect(await analytics(user)).toHaveLength(1);expect(await recommendations(user)).toHaveLength(1);}
    for(const user of [agent,viewer]){
      await expect(analytics(user)).rejects.toThrow('Analytics access denied');
      await expect(recommendations(user)).rejects.toThrow('Recommendation access denied');
    }
    await expect(analytics(owner,other)).rejects.toThrow('Analytics access denied');
  });
  it('lets only owners and admins switch the assistant for every customer',async()=>{
    for(const user of [owner,admin])await availability(user);
    for(const user of [agent,viewer])await expect(availability(user)).rejects.toThrow('Channel access denied');
    await expect(availability(owner,otherChannel)).rejects.toThrow('Channel access denied');
  });
  it('lets representatives review the Blacklist of their own business only',async()=>{
    // No block exists, so an allowed reviewer reaches the revision check instead of the access check.
    for(const user of [owner,admin,agent])await expect(review(user)).rejects.toThrow('Blacklist changed');
    await expect(review(viewer)).rejects.toThrow('Blacklist access denied');
    await expect(review(agent,other)).rejects.toThrow('Blacklist access denied');
  });
  it('hides analytics rows from non-admins',async()=>{
    const policies=(await db.query<{tablename:string;qual:string}>("select tablename,qual from pg_policies where policyname in ('tenant_insights_read','tenant_recommendation_reset_read') order by tablename")).rows;
    expect(policies).toHaveLength(2);
    for(const policy of policies)expect(policy.qual).toMatch(/owner.*admin/);
    for(const policy of policies)expect(policy.qual).not.toMatch(/agent/);
  });
});
