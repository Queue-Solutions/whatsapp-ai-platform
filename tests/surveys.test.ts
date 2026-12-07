import {describe,expect,it,vi} from 'vitest';
import type {SupabaseClient} from '@supabase/supabase-js';
import {parseSurveyReply,surveyBody,surveyLanguage,surveyList,surveyThanks} from '../src/modules/surveys/survey';
import {MetaMessageSender,SendError} from '../src/modules/whatsapp/sender';
import {parseWebhook} from '../src/modules/whatsapp/parser';
import {SupabaseMessagingRepository} from '../src/modules/messaging/supabase-repository';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {handleSurveySend,SurveyRefused,surveyRefusal,type SurveyRepository} from '../src/modules/admin/survey-send';
import type {WhatsAppConnection} from '../src/config/whatsapp-connections';
import type {MessageContext,PreparedReply} from '../src/modules/messaging/types';

const surveyId='0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',tenant='11111111-1111-4111-8111-111111111111',phone='201000000001';
const secret='synthetic-secret-value-for-unit-tests';
const pilot:WhatsAppConnection={mode:'pilot',tenantId:tenant,appId:'123',phoneNumberId:'9100',appSecret:secret,verifyToken:secret,accessToken:secret,graphVersion:'v24.0',recipients:[phone],sendEnabled:true};
const chars=(text:string)=>[...text].length;

describe('survey message',()=>{
  it.each(['ar','en'] as const)('fits WhatsApp’s list limits in %s and every option maps back to its score',language=>{
    const list=surveyList(surveyId,language);
    expect(chars(list.button)).toBeLessThanOrEqual(20);expect(chars(list.section)).toBeLessThanOrEqual(24);
    expect(list.rows.map(row=>parseSurveyReply(row.id))).toEqual([5,4,3,2,1].map(score=>({surveyId,score})));
    for(const row of list.rows){expect(chars(row.title)).toBeLessThanOrEqual(24);expect(chars(row.id)).toBeLessThanOrEqual(200);}
    expect(surveyBody(language)).toContain('IRAM');
  });
  it('ignores any tapped id that is not a survey rating',()=>{
    for(const id of [undefined,'',`survey:${surveyId}:6`,`survey:${surveyId}:0`,'survey:not-a-uuid:3',`other:${surveyId}:3`,`survey:${surveyId}:3:extra`])expect(parseSurveyReply(id)).toBeNull();
    expect(()=>surveyList('not-a-uuid','ar')).toThrow();
  });
  it('writes the survey in the customer’s language, Arabic when unclear',()=>{
    expect(['عايز اعرف الفروع','Thanks a lot!','👍',null,'ok تمام شكرا'].map(surveyLanguage)).toEqual(['ar','en','ar','ar','ar']);
  });
  it('thanks the customer in a way that fits the score',()=>{
    for(const language of ['ar','en'] as const){
      const [great,good,average,low]=[5,4,3,1].map(score=>surveyThanks(score,language));
      expect(great).toBe(good);expect(average).not.toBe(great);expect(low).not.toBe(average);
    }
    expect(surveyThanks(2,'en')).toMatch(/sorry/i);expect(surveyThanks(5,'ar')).toMatch(/شكرًا/);
  });
});

describe('sending the survey',()=>{
  const reply:PreparedReply={tenant_id:tenant,outbound_id:'out',phone_number_id:'9100',recipient:phone,authorization_scope:'approved_recipient',body:surveyBody('ar'),list:surveyList(surveyId,'ar')};
  it('sends a WhatsApp list message through the same guarded sender',async()=>{
    const fetcher=vi.fn().mockResolvedValue(Response.json({messages:[{id:'wamid.synthetic'}]}));
    await new MetaMessageSender(pilot,fetcher,async()=>true).send(reply);
    const body=JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body).toMatchObject({to:phone,type:'interactive',interactive:{type:'list',body:{text:reply.body},action:{button:reply.list!.button,sections:[{title:reply.list!.section,rows:reply.list!.rows}]}}});
    expect(body.text).toBeUndefined();
  });
  it('never contacts Meta with a list WhatsApp would reject, or to an unapproved customer',async()=>{
    const fetcher=vi.fn();
    const bad=[{...reply.list!,button:'x'.repeat(21)},{...reply.list!,rows:[]},{...reply.list!,rows:[...reply.list!.rows,reply.list!.rows[0]]},{...reply.list!,rows:[{id:'a',title:'x'.repeat(25)}]}];
    for(const list of bad)await expect(new MetaMessageSender(pilot,fetcher,async()=>true).send({...reply,list})).rejects.toMatchObject({ambiguous:false,code:'invalid_list_message'});
    await expect(new MetaMessageSender(pilot,fetcher,async()=>false).send(reply)).rejects.toMatchObject({code:'pilot_guard_rejected'});
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('receiving the rating',()=>{
  const tap=(interactive:unknown)=>({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:'9100'},contacts:[{wa_id:phone}],
    messages:[{id:'wamid.tap',from:phone,timestamp:'1800000000',type:'interactive',interactive}]}}]}]});
  it('reads a tapped list option or button as its title plus its id',()=>{
    const [list]=parseWebhook(tap({type:'list_reply',list_reply:{id:`survey:${surveyId}:4`,title:'⭐⭐⭐⭐ Very good'}})).messages;
    expect(list).toMatchObject({type:'interactive',text:'⭐⭐⭐⭐ Very good',replyId:`survey:${surveyId}:4`,from:phone});
    expect(parseWebhook(tap({type:'button_reply',button_reply:{id:'b1',title:'Yes'}})).messages[0]).toMatchObject({text:'Yes',replyId:'b1'});
    const [malformed]=parseWebhook(tap({type:'list_reply',list_reply:{id:''}})).messages;
    expect(malformed).toMatchObject({type:'interactive',text:null});expect(malformed.replyId).toBeUndefined();
  });
  function repository(rpcResult:{data?:unknown;error?:unknown}={data:true}){
    const calls:string[]=[];
    const query={select:()=>query,eq:()=>query,single:async()=>({data:{tenant_id:tenant,mode:'pilot'},error:null})};
    const db={from:()=>query,rpc:vi.fn(async(name:string)=>{calls.push(name);return name==='record_survey_response'?{data:null,error:null,...rpcResult}:{data:null,error:null};})} as unknown as SupabaseClient;
    return {calls,db,repo:new SupabaseMessagingRepository(db,'9100',pilot)};
  }
  const message={phoneNumberId:'9100',providerMessageId:'wamid.tap',from:phone,occurredAt:new Date().toISOString(),type:'interactive',text:'⭐⭐ Fair'};
  it('records a survey rating before storing the message, so the assistant sees it',async()=>{
    const {calls,db,repo}=repository();
    await repo.ingest({...message,replyId:`survey:${surveyId}:2`});
    expect(calls).toEqual(['record_survey_response','ingest_moderated_message']);
    expect((db.rpc as ReturnType<typeof vi.fn>).mock.calls[0][1]).toEqual({p_phone:'9100',p_provider_id:'wamid.tap',p_from:phone,p_user_id:null,p_survey:surveyId,p_score:2});
  });
  it('stores other tapped options as ordinary messages, and a failed record makes the webhook retry',async()=>{
    const plain=repository();await plain.repo.ingest({...message,replyId:'not-a-survey'});expect(plain.calls).toEqual(['ingest_moderated_message']);
    const failing=repository({error:{message:'unavailable'}});
    await expect(failing.repo.ingest({...message,replyId:`survey:${surveyId}:2`})).rejects.toThrow();
    expect(failing.calls).toEqual(['record_survey_response']);
  });
  function strategy(){
    const complete=vi.fn(),classifyIntent=vi.fn(),load=vi.fn(async()=>[]);
    return {complete,classifyIntent,load,s:new GroundedStrategy(load,{reserve:vi.fn(),finish:vi.fn()},{complete,classifyIntent})};
  }
  const base:MessageContext={tenantId:tenant,conversationId:'c',requestKey:'message:1',type:'interactive',text:'⭐⭐⭐⭐⭐ ممتاز',history:[],eligible:true};
  it.each([[5,'ar'],[3,'en'],[1,'ar']] as const)('thanks the customer for a %s-star rating in %s without calling the model',async(score,language)=>{
    const {s,complete,classifyIntent}=strategy();
    const decision=await s.reply({...base,surveyRating:{score,language}});
    expect(decision).toMatchObject({action:'clarify',reason:'social_survey_thanks',text:surveyThanks(score,language)});
    expect(complete).not.toHaveBeenCalled();expect(classifyIntent).not.toHaveBeenCalled();
  });
  it('stays quiet for a repeated or unknown tap, and when the assistant is off for the chat',async()=>{
    const {s,complete}=strategy();
    expect((await s.reply(base)).action).toBe('suppress');
    expect((await s.reply({...base,eligible:false,surveyRating:{score:5,language:'ar'}})).action).toBe('suppress');
    expect(complete).not.toHaveBeenCalled();
  });
});

describe('survey endpoint',()=>{
  const ok:PreparedReply={tenant_id:tenant,outbound_id:'out',phone_number_id:'9100',recipient:phone,body:'Q',list:surveyList(surveyId,'en')};
  const request=(body:unknown,auth='Bearer token')=>new Request('https://example.test/api/dashboard/survey',{method:'POST',headers:{authorization:auth},body:JSON.stringify(body)});
  const input={conversationId:'22222222-2222-4222-8222-222222222222',requestId:surveyId};
  function deps(prepare:SurveyRepository['prepare'],send:(reply:PreparedReply)=>Promise<string>){
    const finish=vi.fn(async()=>{}),sendSpy=vi.fn(send),prepareSpy=vi.fn(prepare);
    return {finish,send:sendSpy,prepare:prepareSpy,deps:{authenticate:async(token:string)=>token==='token'?'actor':null,services:()=>({repository:{prepare:prepareSpy,finish},sender:{send:sendSpy}})}};
  }
  it('requires a signed-in member and a valid request before preparing anything',async()=>{
    const d=deps(async()=>({state:'new',reply:ok}),async()=>'wamid');
    expect((await handleSurveySend(request(input,''),d.deps)).status).toBe(401);
    expect((await handleSurveySend(request(input,'Bearer wrong'),d.deps)).status).toBe(401);
    expect((await handleSurveySend(request({...input,extra:1}),d.deps)).status).toBe(400);
    expect((await handleSurveySend(request({conversationId:'x',requestId:surveyId}),d.deps)).status).toBe(400);
    expect(d.prepare).not.toHaveBeenCalled();
  });
  it('sends once and records the result; a repeated request never sends again',async()=>{
    const d=deps(async()=>({state:'new',reply:ok}),async()=>'wamid.sent');
    expect(await (await handleSurveySend(request(input),d.deps)).json()).toEqual({state:'sent'});
    expect(d.finish).toHaveBeenCalledWith(surveyId,'sent','wamid.sent',null);
    const again=deps(async()=>({state:'sent'}),async()=>'wamid.other');
    expect(await (await handleSurveySend(request(input),again.deps)).json()).toEqual({state:'sent'});expect(again.send).not.toHaveBeenCalled();
  });
  it('marks a send with an unknown outcome for review and a rejected one as failed',async()=>{
    const unknown=deps(async()=>({state:'new',reply:ok}),async()=>{throw new SendError(true,'network_outcome_unknown');});
    expect(await (await handleSurveySend(request(input),unknown.deps)).json()).toEqual({state:'needs_review'});
    expect(unknown.finish).toHaveBeenCalledWith(surveyId,'needs_review',null,'network_outcome_unknown');
    const rejected=deps(async()=>({state:'new',reply:ok}),async()=>{throw new SendError(false,'meta_http_400');});
    expect(await (await handleSurveySend(request(input),rejected.deps)).json()).toEqual({state:'failed'});
  });
  it('explains why the database refused a survey',async()=>{
    for(const [message,expected] of [['Survey already sent','last 24 hours'],['Customer service window expired','24 hours of their last message'],['Customer is blacklisted','blacklisted']]){
      const refused=surveyRefusal(message);expect(refused).toBeInstanceOf(SurveyRefused);
      const d=deps(async()=>{throw refused;},async()=>'wamid');
      const response=await handleSurveySend(request(input),d.deps);
      expect(response.status).toBe(409);expect((await response.json()).error).toContain(expected);expect(d.send).not.toHaveBeenCalled();
    }
    expect(surveyRefusal('Test guard rejected')).toBeNull();
  });
});
