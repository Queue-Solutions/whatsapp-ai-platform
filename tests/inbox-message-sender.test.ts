import {describe,it,expect} from 'vitest';
import type {SupabaseClient} from '@supabase/supabase-js';
import {InboxRepository,messageSender} from '../src/modules/admin/inbox';

const out=(message_type='text',reply_to_message_id:string|null=null)=>({direction:'outbound',message_type,reply_to_message_id});

describe('who sent an outgoing message',()=>{
  it.each([
    ['an assistant reply to a customer message',out('text','in-1'),null,'assistant'],
    ['an assistant reply with a photo or voice reply type',out('image','in-2'),null,'assistant'],
    ['a dashboard reply by the viewer',out(),'me','you'],
    ['a dashboard photo by another team member',out('image'),'colleague','team'],
    ['a satisfaction survey sent from the dashboard',out('interactive'),'colleague','survey'],
    ['a reply typed in the WhatsApp Business app',out(),null,'business_app'],
    ['a photo sent from the WhatsApp Business app',out('image'),null,'business_app'],
  ] as const)('labels %s',(_name,message,actor,expected)=>{
    expect(messageSender(message,actor,'me')).toBe(expected);
  });
  it('never labels customer messages',()=>{
    expect(messageSender({direction:'inbound',message_type:'text',reply_to_message_id:null},'me','me')).toBeNull();
  });
});

function fakeDb(tables:Record<string,{data:unknown[]|null;error:unknown}>,viewer='me',authors:{data:unknown[]|null;error:unknown}={data:null,error:{message:'function does not exist'}}){
  const calls:Array<{table:string;filters:Array<[string,string,unknown]>}>=[];
  const builder=(table:string)=>{
    const call={table,filters:[] as Array<[string,string,unknown]>};calls.push(call);
    const chain:Record<string,unknown>={};
    for(const method of ['select','order','limit'])chain[method]=()=>chain;
    for(const method of ['eq','in'])chain[method]=(column:string,value:unknown)=>{call.filters.push([method,column,value]);return chain;};
    chain.then=(resolve:(value:unknown)=>unknown)=>Promise.resolve(structuredClone(tables[table])).then(resolve);
    return chain;
  };
  const db={from:builder,rpc:async(name:string)=>{calls.push({table:`rpc:${name}`,filters:[]});return structuredClone(authors);},auth:{getSession:async()=>({data:{session:{user:{id:viewer}}}})}} as unknown as SupabaseClient;
  return {db,calls};
}
const row=(id:string,direction:string,extra:Record<string,unknown>={})=>({id,direction,body:id,message_type:'text',media_id:null,delivery_status:'read',occurred_at:'2026-12-16T10:00:00Z',created_at:'2026-12-16T10:00:00Z',reply_to_message_id:null,...extra});

describe('inbox messages carry their sender',()=>{
  // Newest first, as the query returns them.
  const messages=[row('app','outbound'),row('mine','outbound'),row('ai','outbound',{reply_to_message_id:'q'}),row('q','inbound')];
  it('labels each outgoing message from this conversation’s reply records only',async()=>{
    const {db,calls}=fakeDb({messages:{data:messages,error:null},manual_reply_requests:{data:[{outbound_id:'mine',actor_id:'me'}],error:null}});
    const result=await new InboxRepository(db).messages('tenant','conversation');
    expect(result.map(m=>[m.id,m.sender])).toEqual([['q',null],['ai','assistant'],['mine','you'],['app','business_app']]);
    expect(result.every(m=>!('reply_to_message_id' in m))).toBe(true);
    const manual=calls.find(call=>call.table==='manual_reply_requests')!;
    expect(manual.filters).toEqual(expect.arrayContaining([['eq','tenant_id','tenant'],['eq','conversation_id','conversation'],['in','outbound_id',['app','mine']]]));
  });
  it('names the team member who wrote a dashboard reply',async()=>{
    const team=[row('colleague','outbound'),row('mine','outbound'),row('ai','outbound',{reply_to_message_id:'q'}),row('q','inbound')];
    const {db,calls}=fakeDb({messages:{data:team,error:null},manual_reply_requests:{data:null,error:{message:'unused'}}},'me',
      {data:[{outbound_id:'colleague',actor_id:'sara-id',author:'sara'},{outbound_id:'mine',actor_id:'me',author:'ziad'}],error:null});
    const result=await new InboxRepository(db).messages('tenant','conversation');
    expect(result.map(m=>[m.id,m.sender,m.author])).toEqual([['q',null,undefined],['ai','assistant',undefined],['mine','you',undefined],['colleague','team','sara']]);
    expect(calls.some(call=>call.table==='manual_reply_requests')).toBe(false);
  });
  it('still shows the messages, without labels, when reply records cannot be read',async()=>{
    const {db}=fakeDb({messages:{data:messages,error:null},manual_reply_requests:{data:null,error:{message:'denied'}}});
    const result=await new InboxRepository(db).messages('tenant','conversation');
    expect(result.map(m=>m.id)).toEqual(['q','ai','mine','app']);
    expect(result.every(m=>m.sender===null)).toBe(true);
  });
});
