import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';

const tenant='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',rep='cccccccc-cccc-4ccc-8ccc-cccccccccccc',gone='dddddddd-dddd-4ddd-8ddd-dddddddddddd',outsider='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const channel='40000000-0000-4000-8000-000000000001',customer='10000000-0000-4000-8000-000000000001',conversation='50000000-0000-4000-8000-000000000001';
const replies={owner:'60000000-0000-4000-8000-000000000001',rep:'60000000-0000-4000-8000-000000000002',gone:'60000000-0000-4000-8000-000000000003',ai:'60000000-0000-4000-8000-000000000004'};

describe('reply authors in the database',()=>{
  let db:PGlite;
  async function as<T>(user:string,sql:string,args:unknown[]=[]){
    await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);await db.exec('set role authenticated');
    try{return (await db.query<T>(sql,args)).rows;}finally{await db.exec('reset role');}
  }
  const authors=(user:string)=>as<{outbound_id:string;actor_id:string;author:string}>(user,'select * from public.conversation_reply_authors($1) order by outbound_id',[conversation]);
  beforeAll(async()=>{
    db=new PGlite();
    await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
    for(const file of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
  });
  afterAll(async()=>{await db.close();});
  beforeEach(async()=>{
    await db.exec('reset role;truncate public.tenants,auth.users cascade;');
    await db.query("insert into public.tenants(id,name,slug) values($1,'Demo','demo'),($2,'Other','other')",[tenant,other]);
    await db.query("insert into public.whatsapp_channels(id,tenant_id,phone_number_id) values($1,$2,'9001')",[channel,tenant]);
    await db.query(`insert into auth.users values
      ($1,'owner.person@example.com','{}'),
      ($2,'sara@users.queuesolutions.invalid','{"username":"sara"}'),
      ($3,'removed-${gone}@users.queuesolutions.invalid','{"username":null,"removed":true}'),
      ($4,'outsider@example.com','{}')`,[owner,rep,gone,outsider]);
    await db.query("insert into public.tenant_memberships values($1,$2,'owner'),($1,$3,'agent'),($1,$4,'agent'),($5,$6,'owner')",[tenant,owner,rep,gone,other,outsider]);
    await db.query("insert into public.customers(id,tenant_id,whatsapp_id) values($1,$2,'201000000001')",[customer,tenant]);
    await db.query("insert into public.conversations(id,tenant_id,customer_id,channel_id,last_inbound_at) values($1,$2,$3,$4,now())",[conversation,tenant,customer,channel]);
    for(const id of Object.values(replies))
      await db.query("insert into public.messages(id,tenant_id,conversation_id,channel_id,direction,message_type,body,delivery_status,occurred_at) values($1,$2,$3,$4,'outbound','text','x','sent',now())",[id,tenant,conversation,channel]);
    await db.query(`insert into public.manual_reply_requests(id,tenant_id,conversation_id,actor_id,outbound_id,state) values
      (gen_random_uuid(),$1,$2,$3,$4,'sent'),(gen_random_uuid(),$1,$2,$5,$6,'sent'),(gen_random_uuid(),$1,$2,$7,$8,'sent')`,
      [tenant,conversation,owner,replies.owner,rep,replies.rep,gone,replies.gone]);
  });
  it('names the team member who wrote each dashboard reply, for every member of the business',async()=>{
    for(const user of [owner,rep]){
      expect(await authors(user)).toEqual([
        {outbound_id:replies.owner,actor_id:owner,author:'owner.person'},
        {outbound_id:replies.rep,actor_id:rep,author:'sara'},
        {outbound_id:replies.gone,actor_id:gone,author:'Former team member'},
      ]);
    }
  });
  it('never returns a full e-mail address',async()=>{
    expect((await authors(rep)).map(row=>row.author).join(' ')).not.toContain('@');
  });
  it('refuses members of another business and unknown conversations',async()=>{
    await expect(authors(outsider)).rejects.toThrow('Conversation access denied');
    await expect(as(owner,'select * from public.conversation_reply_authors($1)',['50000000-0000-4000-8000-00000000ffff'])).rejects.toThrow('Conversation access denied');
  });
});
