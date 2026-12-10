import {describe,expect,it,vi} from 'vitest';
import type {SupabaseClient} from '@supabase/supabase-js';
import {SupabaseMessagingRepository} from '../src/modules/messaging/supabase-repository';
import {drainMessages,processIncomingMessage} from '../src/modules/messaging/process-incoming-message';
import type {MessageContext,MessageJob,MessagingRepository} from '../src/modules/messaging/types';

const now=Date.parse('2026-12-10T11:04:30Z');
const at=(seconds:number)=>new Date(now-seconds*1000).toISOString();
const job:MessageJob={id:'job',tenant_id:'tenant',inbound_message_id:'name',lease_token:'lease'};

/** A minimal Supabase stand-in: each table answers its single row and its list, the history comes from the RPC. */
function database(history:Array<{id:string;body:string|null;direction:string;occurred_at:string}>,dropped:string[],types:Record<string,string>){
  const single:Record<string,unknown>={
    messages:{tenant_id:'tenant',conversation_id:'chat',channel_id:'channel',body:'عماد',message_type:'text',media_id:null,provider_message_id:'wamid.name',moderation_state:'clear',occurred_at:at(0),created_at:at(0)},
    conversations:{customer_id:'customer',followup_purpose:null,followup_role:null,automation_mode:'auto',automation_epoch:1,status:'open',last_inbound_at:at(0),context_reset_at:null,
      followup_state:'collecting',followup_name:null,followup_phone:null,attention_state:'waiting',attention_reason:'human_requested',attention_summary:'Callback'},
    whatsapp_channels:{enabled:true,mode:'test',phone_number_id:'9001',assistant_scope:'all'},
  };
  const lists:Record<string,unknown[]>={
    message_jobs:dropped.map(id=>({inbound_message_id:id})),
    messages:Object.entries(types).map(([id,message_type])=>({id,message_type})),
  };
  const from=vi.fn((table:string)=>{
    const query:Record<string,unknown>={};
    for(const method of ['select','eq','in'])query[method]=()=>query;
    query.single=async()=>({data:single[table],error:null});
    query.maybeSingle=async()=>({data:null,error:null});
    query.then=(resolve:(value:unknown)=>unknown)=>Promise.resolve({data:lists[table]??[],error:null}).then(resolve);
    return query;
  });
  const rpc=vi.fn(async()=>({data:history,error:null}));
  return {from,rpc} as unknown as SupabaseClient;
}

describe('a quick burst of messages is answered once',()=>{
  it('answers the latest message together with the earlier ones whose replies were dropped',async()=>{
    const history=[
      {id:'phone',body:'٠١١١٦٦٥٧٦٦٢',direction:'inbound',occurred_at:at(4)},
      {id:'ask',body:'يرجى إرسال اسمك ورقم الهاتف الأنسب للتواصل.',direction:'outbound',occurred_at:at(30)},
      {id:'call-me',body:'ممكن حد يكلمني',direction:'inbound',occurred_at:at(40)},
    ];
    const repo=new SupabaseMessagingRepository(database(history,['phone'],{phone:'text'}),'9001');
    const context=await repo.context(job);
    expect(context.text).toBe('٠١١١٦٦٥٧٦٦٢\nعماد');
    expect(context.history).toEqual([{role:'user',content:'ممكن حد يكلمني'},{role:'assistant',content:'يرجى إرسال اسمك ورقم الهاتف الأنسب للتواصل.'}]);
  });

  it.each([
    ['answered earlier',[],{phone:'text'}],
    ['not text',['phone'],{phone:'image'}],
  ] as const)('keeps a message that was %s as history',async(_label,dropped,types)=>{
    const history=[{id:'phone',body:'٠١١١٦٦٥٧٦٦٢',direction:'inbound',occurred_at:at(4)}];
    const context=await new SupabaseMessagingRepository(database(history,[...dropped],{...types}),'9001').context(job);
    expect(context.text).toBe('عماد');expect(context.history).toEqual([{role:'user',content:'٠١١١٦٦٥٧٦٦٢'}]);
  });

  it('does not merge a message from long before',async()=>{
    vi.useFakeTimers({now});
    try{
      const history=[{id:'old',body:'بكام؟',direction:'inbound',occurred_at:at(600)}];
      const context=await new SupabaseMessagingRepository(database(history,['old'],{old:'text'}),'9001').context(job);
      expect(context.text).toBe('عماد');
    }finally{vi.useRealTimers();}
  });

  it('drops a reply when the customer wrote again meanwhile, without sending, and answers the newer message next',async()=>{
    const context:MessageContext={tenantId:'tenant',conversationId:'chat',type:'text',text:'٠١١١٦٦٥٧٦٦٢',eligible:true,history:[]};
    const second={...job,id:'job-2',inbound_message_id:'name',lease_token:'lease-2'};
    const claim=vi.fn().mockResolvedValueOnce(job).mockResolvedValueOnce(second).mockResolvedValueOnce(null);
    const supersede=vi.fn(async(item:MessageJob)=>item.id==='job');
    const prepareDecision=vi.fn(async()=>({outbound_id:'out',phone_number_id:'9001',recipient:'allowed',body:'reply'}));
    const send=vi.fn(async()=>'provider'),complete=vi.fn();
    const repository={claim,context:async()=>context,supersede,prepareDecision,complete} as unknown as MessagingRepository;
    // A reply that took longer than the claim window still lets the newer message be answered now.
    let clock=0;const spy=vi.spyOn(Date,'now').mockImplementation(()=>clock+=4_000);
    try{
      expect(await drainMessages({repository,sender:{send},strategy:{reply:async()=>({action:'clarify',reason:'human_requested',text:'reply',sources:[]})}},3,5_000))
        .toEqual(['superseded','sent']);
    }finally{spy.mockRestore();}
    expect(supersede).toHaveBeenCalledTimes(2);expect(prepareDecision).toHaveBeenCalledTimes(1);expect(prepareDecision).toHaveBeenCalledWith(second,expect.anything());
    expect(send).toHaveBeenCalledOnce();
  });

  it('never drops a reply when the repository cannot check',async()=>{
    const prepare=vi.fn(async()=>({outbound_id:'out',phone_number_id:'9001',recipient:'allowed',body:'reply'})),complete=vi.fn();
    const repository={context:async()=>({tenantId:'t',conversationId:'c',type:'text',text:'hi',eligible:true}),prepare,complete} as unknown as MessagingRepository;
    expect(await processIncomingMessage(job,{repository,sender:{send:async()=>'p'},strategy:{reply:async()=>'reply'}})).toBe('sent');
  });
});

describe('deploying before the database migration',()=>{
  const missing={data:null,error:{code:'PGRST202',message:'Could not find the function'}};
  it('claims the old way and never drops a reply',async()=>{
    const job={id:'j',tenant_id:'t',inbound_message_id:'m',lease_token:'l'};
    const rpc=vi.fn(async(name:string,args:Record<string,unknown>)=>name==='expire_manual_replies'?{data:null,error:null}
      :name==='claim_message_job'&&'p_settle_ms' in args?missing
      :name==='claim_message_job'?{data:[job],error:null}:missing);
    const repo=new SupabaseMessagingRepository({rpc} as unknown as SupabaseClient,'9001');
    expect(await repo.claim()).toEqual(job);expect(await repo.supersede(job)).toBe(false);
    expect(rpc).toHaveBeenCalledWith('claim_message_job',{p_phone:'9001'});
  });
  it('still fails loudly on any other database error',async()=>{
    const rpc=vi.fn(async(name:string)=>name==='expire_manual_replies'?{data:null,error:null}:{data:null,error:{code:'42501',message:'denied'}});
    const repo=new SupabaseMessagingRepository({rpc} as unknown as SupabaseClient,'9001');
    await expect(repo.claim()).rejects.toThrow('claim_message_job');
    await expect(repo.supersede({id:'j',tenant_id:'t',inbound_message_id:'m',lease_token:'l'})).rejects.toThrow('supersede_message_job');
  });
});
