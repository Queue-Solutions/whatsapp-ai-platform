import {describe,expect,it,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {requestedDetail} from '../src/modules/ai/branch-dialogue';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {IntentDecision} from '../src/modules/ai/intent-classification';
import type {MessageContext} from '../src/modules/messaging/types';

// Synthetic catalog: one branch with BTC service, one jewelry-only branch.
let order=0;
const branch=(label:string,value:Record<string,unknown>):KnowledgeSource=>({id:label,label,kind:'fact',updatedAt:'2026-12-06',branchOrder:order++,content:JSON.stringify({category:'branch',value:{
  hours:'Daily from 11:00 AM to 10:00 PM',btcEnabled:false,maintenanceEnabled:false,...value}})});
const catalog=[
  branch('K1',{name:'TJH Orbit',city:'Nasr City',nameAr:'TJH أوربت',cityAr:'مدينة نصر',address:'Orbit Mall, second floor',mapsUrl:'https://maps.app.goo.gl/orbit',
    btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:30 PM',btcPhone:'01200000001'}),
  branch('K2',{name:'IRAM Lumen',city:'Giza',nameAr:'ارم لومن',cityAr:'الجيزة',address:'Lumen Street 4',mapsUrl:'https://maps.app.goo.gl/lumen',
    btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:30 PM',btcPhone:'01200000002'}),
  branch('K3',{name:'TJH Harbor',city:'Tanta',nameAr:'TJH هاربر',cityAr:'طنطا',address:'Harbor Square 2',mapsUrl:'https://maps.app.goo.gl/harbor'}),
];
type Classified=Partial<IntentDecision>;
const classification=(language:'ar'|'en',d:Classified)=>({decision:{intent:'branch' as const,confidence:.97,language,product:'unknown' as const,branchMode:'none' as const,branchDetail:'none' as const,
  branchLabels:[] as string[],originEvidence:'',originQuery:'',originLatitude:null,originLongitude:null,normalizedQuery:'',analyticsTopic:'',summary:'',risk:'none' as const,contactName:'',repeatFollowup:false,...d} as IntentDecision,input:1,output:1});
/** Replays a chat turn by turn, with what the classifier said about each turn. */
async function chat(turns:Array<[string,Classified]>,language:'ar'|'en'){
  const queue=[...turns.map(([,d])=>d)];
  const classifyIntent=vi.fn(async()=>classification(language,queue.shift()!));
  const complete=vi.fn(async()=>{throw new Error('the model should not be needed');});
  const strategy=new GroundedStrategy(async()=>catalog,{reserve:vi.fn(async()=>({status:'new' as const,id:'r'})),finish:vi.fn()},{complete,classifyIntent});
  const history:NonNullable<MessageContext['history']>=[],replies:string[]=[];
  for(const [index,[text]] of turns.entries()){
    const reply=await strategy.reply({tenantId:'t',conversationId:'c',requestKey:`m${index}`,type:'text',eligible:true,text,history:[...history]});
    replies.push(reply.text);history.push({role:'user',content:text},{role:'assistant',content:reply.text});
  }
  return replies;
}
// The classifier calls the last question a general branch question, as it did in a live chat.
const general={branchMode:'detail' as const,branchDetail:'general' as const,branchLabels:['K1']};

describe('a branch detail the customer asks for is answered the first time',()=>{
  const btcChat=(question:string,language:'ar'|'en')=>chat([
    [language==='ar'?'فروع السبايك':'Which branches have bullion?',{product:'btc',branchMode:'directory',normalizedQuery:'BTC'}],
    [language==='ar'?'TJH أوربت':'TJH Orbit',{product:'btc',...general}],
    [question,{product:'btc',...general,normalizedQuery:'TJH Orbit'}],
  ],language);
  it.each([['مواعيده ايه ؟','ar'],['بيفتح الساعة كام؟','ar'],['what are its hours?','en'],['what time does it open?','en']] as const)
  ('BTC branch hours: "%s"',async(question,language)=>{
    const reply=(await btcChat(question,language))[2];
    expect(reply).toMatch(/12:00/);expect(reply).toMatch(/TJH (?:أوربت|Orbit)/);
  });
  it.each([['رقمه ايه؟','ar'],['what is the number?','en']] as const)('BTC branch phone: "%s"',async(question,language)=>{
    expect((await btcChat(question,language))[2]).toContain('01200000001');
  });
  it.each([['ابعتلي اللوكيشن','ar'],['send me the location','en']] as const)('BTC branch location: "%s"',async(question,language)=>{
    expect((await btcChat(question,language))[2]).toContain('maps.app.goo.gl/orbit');
  });
  it.each([['مواعيده ايه','ar'],['opening hours?','en']] as const)('jewelry branch hours: "%s"',async(question,language)=>{
    const reply=(await chat([
      [language==='ar'?'فروع المجوهرات':'jewelry branches',{product:'jewelry',branchMode:'directory',normalizedQuery:'jewelry branches'}],
      [language==='ar'?'اللي في طنطا':'the one in Tanta',{product:'jewelry',branchMode:'detail',branchDetail:'general',branchLabels:['K3']}],
      [question,{product:'jewelry',branchMode:'detail',branchDetail:'general',branchLabels:['K3'],normalizedQuery:'TJH Harbor'}],
    ],language))[2];
    expect(reply).toMatch(/11:00/);expect(reply).toMatch(/TJH (?:هاربر|Harbor)/);
    expect(reply).not.toContain('Harbor Square 2');// Hours, not the location card again.
  });
  it('reads the requested detail from the customer’s words',()=>{
    expect(['مواعيده ايه ؟','الفرع بيقفل امتى','what are the opening hours'].map(requestedDetail)).toEqual(['hours','hours','hours']);
    expect(['رقم التليفون','can I call them?'].map(requestedDetail)).toEqual(['phone','phone']);
    expect(['العنوان فين','send the location'].map(requestedDetail)).toEqual(['address','address']);
    expect(['بتاع مدينة نصر','TJH Orbit'].map(requestedDetail)).toEqual([null,null]);
  });
});
