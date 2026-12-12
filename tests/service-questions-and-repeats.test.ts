import {describe,it,expect,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {isProductExplanationRequest} from '../src/modules/ai/product-explanation';
import {sharedBranchDetailReply} from '../src/modules/ai/shared-branch-detail';
import type {IntentDecision} from '../src/modules/ai/intent-classification';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {ModelDecision} from '../src/modules/ai/openai';
import type {MessageContext} from '../src/modules/messaging/types';
import {iramCatalog,iramBranches,iramFaqs} from './fixtures/iram-catalog';

type Turn={role:'user'|'assistant';content:string};
const intent=(overrides:Partial<IntentDecision>):IntentDecision=>({intent:'business_question',confidence:.95,language:'ar',product:'unknown',branchMode:'none',
  branchDetail:'none',branchLabels:[],originEvidence:'',originQuery:'',originLatitude:null,originLongitude:null,normalizedQuery:'x',analyticsTopic:'',summary:'',risk:'none',...overrides});
const btcPhone=(index:number)=>`0120000${String(index).padStart(4,'0')}`;

function harness(sources:KnowledgeSource[]=iramCatalog,classify:(text:string)=>IntentDecision|null=()=>null,
  answer=vi.fn(async(request:string)=>({decision:{action:'unavailable',text:request?'غير متاح':'',sourceLabels:[]} as ModelDecision,input:1,output:1}))){
  let current='',n=0;
  const classifyIntent=vi.fn(async()=>{const decision=classify(current);if(!decision)throw new Error('no classification');return {decision:{...decision,normalizedQuery:current},input:1,output:1};});
  const reserved:string[]=[];
  const strategy=new GroundedStrategy(async()=>sources,{reserve:async(_tenant:string,key:string)=>{reserved.push(key);return {status:'new' as const,id:`r${n++}`};},finish:async()=>{}},
    {complete:answer,classifyIntent},'whatsapp',{pin:async()=>null,area:async()=>null});
  const history:Turn[]=[];
  const send=async(text:string)=>{
    current=text;
    const context:MessageContext={tenantId:'tenant',conversationId:'c',requestKey:`m${n++}`,type:'text',eligible:true,text,history:[...history]};
    const decision=await strategy.reply(context);
    history.push({role:'user',content:text},{role:'assistant',content:decision.text});
    return decision;
  };
  return {send,history,answer,classifyIntent,reserved};
}

describe('service-wide detail questions name no branch',()=>{
  const hoursQuestion=(product:IntentDecision['product'])=>()=>intent({intent:'branch',product,branchMode:'detail',branchDetail:'hours'});
  it.each([
    ['مواعيد ال btc ايه ؟','ar','يوميًا من 12:00 ظهرًا إلى 8:30 مساءً'],
    ['BTC opening times?','en','Daily from 12:00 PM to 8:30 PM'],
    ['الـ BTC بيفتح امتى؟','ar','ما عدا الجمعة من 2:00 مساءً'],
  ])('answers the shared BTC hours for “%s” instead of asking which branch',async(text,language,expected)=>{
    const h=harness(iramCatalog,()=>({...hoursQuestion('btc')(),language:language as 'ar'|'en'}));
    const reply=await h.send(text);
    expect(reply.action).toBe('answer');
    expect(reply.text).toContain(expected);
    expect(reply.text).not.toMatch(/تقصد أي فرع|Which branch do you mean/);
    expect(h.answer).not.toHaveBeenCalled();
  });
  it('groups opening hours that differ between branches instead of asking which branch',async()=>{
    const h=harness(iramCatalog,hoursQuestion('unknown'));
    const reply=await h.send('مواعيدكم ايه؟');
    expect(reply.text).toContain('بتختلف حسب الفرع');
    expect(reply.text).toMatch(/TJH الكوثر، TJH سنزو مول وTJH فندق كمبنسكي: يوميًا من 12:00/);
    expect(reply.text).toMatch(/باقي الفروع: .*11:00/);
  });
  it('answers shared maintenance hours from the branches that offer maintenance',()=>{
    const reply=sharedBranchDetailReply({tenantId:'t',conversationId:'c',text:'What are the maintenance hours?',history:[],type:'text'} as MessageContext,iramCatalog,'hours','maintenance');
    expect(reply?.text).toMatch(/^Maintenance service hours at every branch that offers this service:\nDaily from 1:00 PM to 9:00 PM/);
    expect(reply?.sources).toHaveLength(6);
  });
  it('still asks for the branch when the detail really is branch-specific',async()=>{
    const phone=harness(iramCatalog,()=>intent({intent:'branch',product:'btc',branchMode:'detail',branchDetail:'phone'}));
    expect((await phone.send('رقم ال btc كام؟')).text).toContain('تقصد أي فرع');
    const scattered=iramBranches.map((source,index)=>({...source,content:source.content.replace(/"hours":"[^"]*"/,`"hours":"Daily ${index+8}:00 AM to 9:00 PM"`)}));
    const hours=harness([...iramFaqs,...scattered],hoursQuestion('unknown'));
    expect((await hours.send('بتفتحوا امتى؟')).text).toContain('تقصد أي فرع');
  });
});

describe('a question word before BTC is not a request to define BTC',()=>{
  it.each(['what is BTC?','What does BTC mean?','يعني ايه BTC؟','ايه هو ال BTC؟','BTC يعني ايه؟','ما هي منتجات BTC؟','ايه الفرق بين المجوهرات و BTC'])('“%s” is a definition',text=>{
    expect(isProductExplanationRequest(text)).toBe(true);
  });
  it.each(['ايه فروع ال BTC ؟','مواعيد ال btc ايه ؟','what is the BTC phone number?','what are the BTC branches?','ايه اقرب فرع BTC','what is the nearest BTC branch?','ايه أسعار BTC'])('“%s” is not a definition',text=>{
    expect(isProductExplanationRequest(text)).toBe(false);
  });
  it('lists the BTC branches after a clarification instead of opening a personal follow-up',async()=>{
    const h=harness(iramCatalog,text=>text.includes('فروع')?intent({intent:'branch',product:'btc',branchMode:'directory',branchDetail:'general'}):intent({intent:'ambiguous',confidence:.4}));
    await h.send('عايز اسأل');
    const reply=await h.send('ايه فروع ال BTC ؟');
    expect(h.classifyIntent).toHaveBeenCalledTimes(2);
    expect(reply.action).toBe('answer');expect(reply.followUp).toBeUndefined();
    expect(reply.text.split('\n').filter(line=>/^\d+\. /.test(line))).toHaveLength(8);
    expect(reply.text).not.toMatch(/ZIA|زيا|الكوثر/);
  });
});

describe('product availability at the branch just shown',()=>{
  const nearestThenPick=async(h:ReturnType<typeof harness>)=>{
    await h.send('ايه فروع ال BTC ؟');
    const details=await h.send('٥');
    expect(details.text).toContain(btcPhone(5));
    return details;
  };
  const classify=(text:string)=>/فروع/.test(text)?intent({intent:'branch',product:'btc',branchMode:'directory',branchDetail:'general'})
    :intent({intent:'product_enquiry',product:'btc',language:/[a-z]/i.test(text)&&!/[ء-ي]/.test(text)?'en':'ar'});
  it.each([
    'عندهم هناك سبايك و جنيهات دهب و كدة ؟',
    'متوفر عندهم جنيهات دهب؟',
    'هل بيبيعوا سبائك؟',
  ])('answers “%s” with a short yes and the BTC phone, not the same detail block',async text=>{
    const h=harness(iramCatalog,classify);
    const details=await nearestThenPick(h);
    const first=await h.send(text);
    expect(first.text).toMatch(/^أيوه، .*سيتي ستارز فيه خدمة منتجات BTC/);
    expect(first.text).toContain(btcPhone(5));
    expect(first.text).not.toContain('City Stars Mall');
    expect(first.text).not.toBe(details.text);
  });
  it('answers in English too, and recognises the question without the classifier',async()=>{
    const h=harness(iramCatalog,text=>/branches/i.test(text)?intent({intent:'branch',language:'en',product:'btc',branchMode:'directory',branchDetail:'general'}):null);
    await h.send('Which branches have BTC?');
    await h.send('5');
    const reply=await h.send('Do they sell gold coins there?');
    expect(reply.text).toMatch(/^Yes — TJH City stars offers our BTC products/);
  });
  it('still sends the details when the customer asks for one of them',async()=>{
    const h=harness(iramCatalog,classify);
    await nearestThenPick(h);
    const reply=await h.send('رقم خدمة BTC عندهم كام؟');
    expect(reply.text).toContain(btcPhone(5));
  });
});

describe('never resend the previous reply for a new message',()=>{
  const korba=()=>intent({intent:'branch',product:'btc',branchMode:'detail',branchDetail:'general',branchLabels:['IRAM Korba']});
  it('lets the model answer when a template would repeat the last message',async()=>{
    const answer=vi.fn(async(request:string)=>({decision:{action:'answer',text:request&&'أيوه، فرع ارم كوربة بيقدم خدمة منتجات BTC.',sourceLabels:['IRAM Korba']} as ModelDecision,input:1,output:1}));
    const h=harness(iramCatalog,korba,answer);
    const first=await h.send('تفاصيل فرع BTC كوربة');
    expect(answer).not.toHaveBeenCalled();
    const second=await h.send('تفاصيل فرع BTC كوربة؟؟');
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0][0]).toContain('do not repeat the previous reply');
    expect(h.reserved.some(key=>key.endsWith(':fresh'))).toBe(true);
    expect(second.text).not.toBe(first.text);
    expect(second.text).toContain('كوربة');
  });
  it('keeps the original reply when the fresh answer is unavailable, and allows the same pick twice',async()=>{
    const h=harness(iramCatalog,korba);
    const first=await h.send('تفاصيل فرع BTC كوربة');
    expect((await h.send('تفاصيل فرع BTC كوربة')).text).toBe(first.text);
    const picks=harness(iramCatalog,()=>intent({intent:'branch',product:'btc',branchMode:'directory',branchDetail:'general'}));
    await picks.send('ايه فروع ال BTC ؟');
    const pick=await picks.send('1');
    expect((await picks.send('1')).text).toBe(pick.text);
    expect(picks.answer).not.toHaveBeenCalled();
  });
});
