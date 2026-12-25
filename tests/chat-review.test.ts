import {describe,it,expect,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {explicitProduct,productIntent,maintenancePattern} from '../src/modules/ai/branch-dialogue';
import {bareProductChoice} from '../src/modules/ai/conversation-context';
import {normalizeIntent} from '../src/modules/ai/branch-scope';
import {customerLanguage} from '../src/modules/ai/language';
import {isCareerEnquiry,type FollowUpContext} from '../src/modules/ai/follow-up';
import {coordinates} from '../src/modules/ai/branch-location';
import type {IntentDecision} from '../src/modules/ai/intent-classification';
import type {ModelDecision} from '../src/modules/ai/openai';
import type {MessageContext} from '../src/modules/messaging/types';
import {iramCatalog,iramBranches} from './fixtures/iram-catalog';

/** Conversation patterns found while reviewing real chats, replayed in several wordings. */
type Classified=Partial<IntentDecision>|null;
const allBranches=iramBranches.map(branch=>branch.label);
const wednesday=new Date('2026-12-23T15:00:00Z'),sunday=new Date('2026-12-20T15:00:00Z'),wednesdayMorning=new Date('2026-12-23T07:00:00Z');
function chat(clock=wednesday,followUp?:FollowUpContext){
  let next:Classified=null,current='',n=0,open=followUp;
  const history:NonNullable<MessageContext['history']>=[];
  const complete=vi.fn(async()=>({decision:{action:'knowledge_gap',text:'',summary:'Not in the approved information.',branchLines:[],sourceLabels:[]} as unknown as ModelDecision,input:1,output:1}));
  const classifyIntent=vi.fn(async()=>{
    if(!next)throw new Error('no classification');
    return {decision:{intent:'business_question',confidence:.95,language:/[ء-ي]/.test(current)?'ar':'en',product:'unknown',branchMode:'none',branchDetail:'none',branchLabels:[],
      originEvidence:'',originQuery:'',originLatitude:null,originLongitude:null,normalizedQuery:current,analyticsTopic:'',summary:'',risk:'none',...next} as IntentDecision,input:1,output:1};
  });
  const strategy=new GroundedStrategy(async()=>iramCatalog,{reserve:async()=>({status:'new' as const,id:`r${n++}`}),finish:async()=>{}},{complete,classifyIntent},
    'whatsapp',{pin:async text=>coordinates(text),area:async()=>null},async()=>{},()=>clock);
  const send=async(text:string,classified:Classified=null,type='text')=>{
    next=classified;current=text;
    const reply=await strategy.reply({tenantId:'t',conversationId:'c',requestKey:`m${n++}`,type,eligible:true,text,history:[...history],followUp:open});
    if(reply.followUp)open={...reply.followUp,reason:reply.reason,summary:reply.attentionSummary??''};
    history.push({role:'user',content:text},{role:'assistant',content:reply.text});
    return reply;
  };
  return {send,complete,history,ticket:()=>open};
}
const hours=(extra:Classified={}):Classified=>({intent:'branch',branchMode:'detail',branchDetail:'hours',...extra});
const korbaBtc:Classified={intent:'branch',product:'btc',branchMode:'detail',branchDetail:'phone',branchLabels:['IRAM Korba']};

describe('the workshop means maintenance',()=>{
  it.each(['الورشة','ورشتكم فين','the workshop','عايز اروح للورشه','technical care'])('recognises “%s”',text=>expect(maintenancePattern.test(normalizeIntent(text))).toBe(true));
  it.each(['ورشفة','عندكم خواتم','work'])('does not read “%s” as maintenance',text=>expect(maintenancePattern.test(normalizeIntent(text))).toBe(false));
  it.each([
    ['الورشة فاتحة اليوم ولا لاء؟',hours({branchLabels:allBranches})],
    ['الورشه شغاله النهارده؟',hours()],
    ['هي الصيانة مفتوحة دلوقتي؟',{intent:'repair',product:'jewelry'} as Classified],
  ])('answers “%s” first, then the branches and hours',async(text,classified)=>{
    const reply=await chat().send(text,classified);
    expect(reply.text).toMatch(/^أيوه، خدمة الصيانة مفتوحة الآن حتى الساعة 9:00 مساءً\./);
    expect(reply.text).toContain('فروع الصيانة ومواعيد العمل');
    expect(reply.text).not.toContain('هل تبحث عن المجوهرات');
  });
  it('says when maintenance is closed today or opens later',async()=>{
    expect((await chat(sunday).send('الورشة فاتحة النهارده؟',hours())).text).toMatch(/^لا، خدمة الصيانة مغلقة اليوم \(الأحد\)\./);
    expect((await chat(wednesdayMorning).send('Is the workshop open today?',hours())).text).toMatch(/^Yes, our maintenance service is open today from 1:00 PM to 9:00 PM, but not open yet\./);
  });
  it('keeps the maintenance topic when an area is named next',async()=>{
    const c=chat();await c.send('عندكم صيانة؟',{intent:'repair'});
    expect((await c.send('في فرع في الغردقة؟',{intent:'branch',branchMode:'directory',branchDetail:'general'})).text).toContain('خدمة الصيانة متاحة في TJH الكوثر');
  });
});

describe('a branch being discussed stays the subject',()=>{
  it.each(['مواعيده ايه؟','الفرع بيقفل امتى','its hours?'])('answers “%s” for the branch just shown',async text=>{
    const c=chat();await c.send('فروع المجوهرات',{intent:'branch',product:'jewelry',branchMode:'directory',branchDetail:'general'});await c.send('1');
    const reply=await c.send(text,hours({product:'jewelry'}));
    expect(reply.text).toMatch(/كوربة|Korba/);expect(reply.text).not.toMatch(/بتختلف حسب الفرع|differ by branch|تقصد أي فرع/);
  });
  it('answers whether that branch is open now',async()=>{
    const c=chat();await c.send('فروع المجوهرات',{intent:'branch',product:'jewelry',branchMode:'directory',branchDetail:'general'});await c.send('1');
    expect((await c.send('الفرع فاتح دلوقتي؟',hours({product:'jewelry'}))).text).toContain('ارم كوربة مفتوح الآن');
  });
  it('still answers for all branches when the question is about all of them',async()=>{
    const c=chat();await c.send('فروع المجوهرات',{intent:'branch',product:'jewelry',branchMode:'directory',branchDetail:'general'});await c.send('1');
    expect((await c.send('مواعيد كل فروعكم ايه؟',hours({product:'jewelry'}))).text).toContain('بتختلف حسب الفرع');
  });
  it.each(['Price also?','how much is it?'])('sends “%s” to that branch instead of asking which one',async text=>{
    const c=chat();await c.send('btc korba branch number',korbaBtc);
    const reply=await c.send(text,{intent:'price_enquiry',product:'btc'});
    expect(reply.followUp?.state).toBe('collecting');expect(reply.text).toContain('IRAM Korba');expect(reply.attentionSummary).toContain('Korba');
  });
  it('sends only the named branch after a list',async()=>{
    const c=chat();await c.send('geo:29.97,31.1',{intent:'nearest_branch',branchMode:'nearest'},'location');await c.send('jewelry');
    const reply=await c.send('send me the location of the Arkan branch',{intent:'branch',product:'jewelry',branchMode:'detail',branchDetail:'address',branchLabels:['IRAM Arkan']});
    expect(reply.text).toContain('IRAM Arkan');expect(reply.text).not.toMatch(/Korba|Maadi/);
  });
});

describe('rejected and misspelled products',()=>{
  it.each([
    ['I need Btc not jewelry','btc'],['jewelry, not BTC','jewelry'],['I don’t want gold bars, I want a ring','jewelry'],
    ['مش عايزه BTC عايزه ألماس','jewelry'],['عايز سبايك مش مجوهرات','btc'],['خاتم بدل السبايك','jewelry'],
    ['عايزه اشتري سيبكه','btc'],['do you have jewelery','jewelry'],['stitch coin 8 gm','btc'],['a gold coin necklace','jewelry'],
    ['jewelry or BTC?',null],['مش عايز BTC',null],['مواعيدكم ايه',null],
  ] as const)('reads “%s” as %s',(text,product)=>expect(explicitProduct(text)).toBe(product));
  it('does not bring a rejected product back from earlier messages',()=>{
    expect(productIntent({text:'مش عايزه BTC',history:[{role:'user',content:'BTC'}]} as MessageContext)).toBeNull();
  });
  it('accepts a product choice that rejects the other one',()=>expect(bareProductChoice('I need BTC not jewelry')).toBe('btc'));
  it.each(['I need stitch coin','عايز جنيه ذهب بتصميم معين 8 جرام'])('treats “%s” as a product enquiry, not a definition of BTC',async text=>{
    const reply=await chat().send(text,{intent:'product_enquiry',product:'btc'});
    expect(reply.text).toMatch(/sales advisor|مسؤول المبيعات|جنيهات الذهب متاحة/);expect(reply.text).toContain('1. ');
  });
});

describe('the contact form does not swallow other messages',()=>{
  const form:FollowUpContext={state:'collecting',name:null,phone:null,reason:'missing_business_information',summary:'Points payment'};
  it.each(['1','١','2.'])('treats “%s” after a list as a branch pick',async pick=>{
    const c=chat(wednesday,form);await c.send('مجوهرات فروع',{intent:'branch',product:'jewelry',branchMode:'directory',branchDetail:'general'});
    const reply=await c.send(pick);
    expect(reply.text).toContain('maps.google.com');expect(reply.text).not.toContain('غير صحيح');
  });
  it('still rejects an incomplete number when a phone number was asked for',async()=>{
    const c=chat(wednesday,form);c.history.push({role:'user',content:'نقاط'},{role:'assistant',content:'يرجى إرسال اسمك ورقم الهاتف الأنسب للتواصل.'});
    expect((await c.send('12')).text).toContain('غير صحيح');
  });
});

describe('questions the approved information does not answer',()=>{
  it.each([['can i pay by points','I don’t have confirmed information'],['ينفع ادفع تقسيط؟','هذه المعلومة غير مؤكدة']])('says so for “%s” before asking for contact details',async(text,expected)=>{
    const reply=await chat().send(text,{});
    expect(reply.text.startsWith(expected)).toBe(true);expect(reply.followUp?.state).toBe('collecting');
  });
  it('adds the question to an open ticket without asking for the same details again',async()=>{
    const c=chat(wednesday,{state:'ready',name:'Maya',phone:'201012345678',reason:'human_requested',summary:'Wants a call'});
    const reply=await c.send('can i pay by points',{});
    expect(reply.followUp).toMatchObject({state:'ready',name:'Maya',phone:'201012345678'});expect(reply.text).not.toMatch(/share your name/);
    expect(reply.attentionSummary).toContain('Wants a call');expect(reply.attentionSummary!.length).toBeLessThanOrEqual(500);
  });
  it('keeps a complaint a complaint when another question is added',async()=>{
    const c=chat(wednesday,{state:'ready',name:'Maya',phone:'201012345678',reason:'complaint',summary:'Damaged ring'});
    expect((await c.send('can i pay by points',{})).reason).toBe('complaint');
  });
});

describe('distance to a branch and shared locations',()=>{
  const located=async()=>{const c=chat();await c.send('geo:30.0912875,31.3263882',{intent:'nearest_branch',branchMode:'nearest'},'location');await c.send('مجوهرات');return c;};
  const nearest:Classified={intent:'nearest_branch',product:'jewelry',branchMode:'nearest'};
  it.each(['فرع سيتي ستارز يبعد عني قد ايه؟','how far is the city stars branch?','المسافة لفرع سيتي ستارز كام'])('answers “%s” from the shared location',async text=>{
    const reply=await (await located()).send(text,nearest);
    expect(reply.text).toMatch(/2\.7/);expect(reply.text).not.toMatch(/المعادي|Maadi/);
  });
  it('asks for the location once, then answers the same question',async()=>{
    const c=chat();const asked=await c.send('how far is the Mansoura branch?',nearest);
    expect(asked.reason).toBe('nearest_branch_location');expect(asked.text).toContain('IRAM Mansoura');
    expect((await c.send('geo:30.0912875,31.3263882',null,'location')).text).toMatch(/IRAM Mansoura is about \d+\.\d km from your location/);
  });
  it.each(['منا لسة باعتلك لوكيشن','I already sent you my location'])('uses the earlier location for “%s”',async text=>{
    const c=await located();c.history.push({role:'user',content:'اقرب فرع'},{role:'assistant',content:'في أي مدينة أو منطقة تتواجد؟'});
    expect((await c.send(text,nearest)).text).toMatch(/كوربة|Korba/);
  });
  it('treats “not far from me” as a nearest-branch request',async()=>{
    expect((await (await located()).send('عايز اقرب فرع مجوهرات مش بعيد عني',nearest)).text).toContain('أقرب الفروع');
  });
});

describe('language, greetings and other events',()=>{
  const arabic:MessageContext['history']=[{role:'user',content:'محتاجه اعرف أقرب فرع ليا'},{role:'assistant',content:'x'}];
  it.each(['btc','technical care','BTC','ok','city stars'])('keeps Arabic after “%s”',text=>expect(customerLanguage({text,history:arabic})).toBe('ar'));
  it.each(['where are you','Hello','I want a ring please'])('switches to English for “%s”',text=>expect(customerLanguage({text,history:arabic})).toBe('en'));
  it.each(['عندكم شغل ؟','فيه شغل؟','في وظايف عندكم'])('reads “%s” as a job enquiry',text=>expect(isCareerEnquiry(text)).toBe(true));
  it('does not read a question about workmanship as a job enquiry',()=>expect(isCareerEnquiry('عندكم شغل ايطالي؟')).toBe(false));
  it.each(['edit','revoke'])('stays quiet for a WhatsApp “%s” event',async type=>expect(await chat().send('',null,type)).toMatchObject({action:'suppress'}));
});
