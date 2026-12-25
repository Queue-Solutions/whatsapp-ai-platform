import {describe,expect,it,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {arabicSchedule,customerLanguage,replyLanguage} from '../src/modules/ai/language';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {MessageContext} from '../src/modules/messaging/types';
import type {IntentDecision} from '../src/modules/ai/intent-classification';
import {selectReturnsKnowledge} from '../src/modules/ai/knowledge-selection';
import {buildRequest} from '../src/modules/ai/openai';

// Synthetic records shaped like the live catalog: some branches were saved
// before the maintenance switch existed and therefore have no such key.
const general='Saturday to Thursday: 11:00 AM to 10:00 PM | Friday: 2:00 PM to 10:00 PM';
const btcHours='Daily from 12:00 PM to 8:30 PM, except Friday from 2:00 PM to 8:30 PM.';
const repairHours='Daily from 1:00 PM to 9:00 PM, except Sunday (weekly day off), and Friday from 2:00 PM to 9:00 PM.';
let order=0;
function branch(label:string,name:string,city:string,options:{btc?:boolean;maintenance?:boolean|'missing'}={}):KnowledgeSource{
  const value:Record<string,unknown>={name,city,address:`${name} Test Address`,hours:general,mapsUrl:`https://maps.google.com/?q=30.0${order},31.2${order}`,phone:'',exceptions:'',
    btcEnabled:!!options.btc,btcHours:options.btc?btcHours:'',btcPhone:options.btc?`0120000000${order}`:''};
  if(options.maintenance!=='missing'){value.maintenanceEnabled=!!options.maintenance;value.maintenanceHours=options.maintenance?repairHours:'';}
  return {id:`id-${label}`,label,kind:'fact',updatedAt:'2026-12-01',branchOrder:order++,content:JSON.stringify({category:'branch',value})};
}
const zia=branch('K3','IRAM ZIA','New Cairo',{maintenance:true});
const nox=branch('K9','IRAM Nox','New Cairo',{btc:true,maintenance:true});
const mivida=branch('K7','TJH Mivida','New Cairo',{btc:true,maintenance:'missing'});
const korba=branch('K6','IRAM Korba','Heliopolis',{btc:true,maintenance:true});
const cityStars=branch('K1','TJH City stars','Nasr City',{btc:true,maintenance:'missing'});
const maadi=branch('K5','TJH Maadi','Maadi',{btc:true,maintenance:'missing'});
const arkan=branch('K2','IRAM Arkan','6th of October City',{btc:true,maintenance:true});
const alex=branch('K12','IRAM Alex','Alexandria',{btc:true,maintenance:true});
const kawthar=branch('K8','TJH El Kawthar','Hurghada',{maintenance:true});
const kempinski=branch('K10','TJH Kempinski Hotel','Hurghada',{maintenance:'missing'});
const senzo=branch('K11','TJH Senzo Mall','Hurghada',{maintenance:'missing'});
const catalog=[zia,nox,mivida,korba,cityStars,maadi,arkan,alex,kawthar,kempinski,senzo];
const base:MessageContext={tenantId:'tenant',conversationId:'chat',requestKey:'message:1',type:'text',text:'',history:[]};

function intent(partial:Partial<IntentDecision>):IntentDecision {
  return {intent:'business_question',confidence:.98,language:'ar',product:'unknown',branchMode:'none',branchDetail:'none',branchLabels:[],
    originEvidence:'',originQuery:'',normalizedQuery:'',analyticsTopic:'',summary:'',risk:'none',contactName:'',repeatFollowup:false,...partial} as IntentDecision;
}
function strategy(decision?:IntentDecision){
  const complete=vi.fn(),classifyIntent=vi.fn(async()=>({decision:decision!,input:100,output:20}));
  const ledger={reserve:vi.fn(async()=>({status:'new' as const,id:'reservation'})),finish:vi.fn()};
  return {complete,classifyIntent,strategy:new GroundedStrategy(async()=>catalog,ledger,decision?{complete,classifyIntent}:{complete})};
}

describe('conversation language stays with the customer',()=>{
  it('weights Arabic over Latin brand and branch names in mixed messages',()=>{
    expect(replyLanguage('عاوز اروح IRAM Arkan')).toBe('ar');expect(replyLanguage('فرع TJH City stars فين؟')).toBe('ar');
    expect(replyLanguage('Where is the Arkan branch?')).toBe('en');
    expect(customerLanguage({text:'٣',history:[{role:'user',content:'عاوز اشتري سبيكة'}]})).toBe('ar');
    expect(customerLanguage({text:'3',history:[{role:'user',content:'Show me BTC branches'}]})).toBe('en');
  });
  it('answers an Arabic number pick from an Arabic BTC list in Arabic with BTC details',async()=>{
    const {strategy:s,complete}=strategy();
    const directory='أكيد، خدمة منتجات BTC متاحة في الفروع دي:\n\n1. IRAM Nox — New Cairo\n2. TJH Mivida — New Cairo\n3. IRAM Korba — Heliopolis\n4. TJH City stars — Nasr City';
    const result=await s.reply({...base,text:'٣',history:[{role:'user',content:'عاوز اشتري سبيكة'},{role:'assistant',content:directory}]});
    expect(result.text).toContain('IRAM Korba');expect(result.text).toContain('رقم خدمة BTC');expect(result.text).not.toMatch(/Here are|BTC phone/);
    expect(complete).not.toHaveBeenCalled();
  });
  it('keeps an Arabic jewelry directory in Arabic after the classifier adds Latin branch names',async()=>{
    const labels=catalog.map(source=>source.label);
    const {strategy:s}=strategy(intent({intent:'branch',product:'jewelry',branchMode:'directory',branchDetail:'general',branchLabels:labels,normalizedQuery:'عاوز الفروع'}));
    const result=await s.reply({...base,text:'عاوز مجوهرات اية الفروع'});
    expect(result.text).toMatch(/^أكيد، دي كل فروع المجوهرات عندنا:/);expect(result.text).toContain('اكتب رقم الفرع');
  });
});

describe('maintenance answers come from the branch switches',()=>{
  it('lists only maintenance-enabled branches, treats a missing switch as off and shows shared hours once in Arabic',async()=>{
    const {strategy:s,complete}=strategy(intent({intent:'repair',normalizedQuery:'الصيانة'}));
    const result=await s.reply({...base,text:'طيب الصيانة'});
    expect(result).toMatchObject({action:'answer',reason:'approved_knowledge'});
    for(const name of ['IRAM ZIA','IRAM Nox','IRAM Korba','IRAM Arkan','IRAM Alex','TJH El Kawthar'])expect(result.text).toContain(name);
    for(const name of ['TJH Mivida','TJH City stars','TJH Maadi','TJH Kempinski','TJH Senzo'])expect(result.text).not.toContain(name);
    expect(result.text.match(/1:00 مساءً إلى 9:00 مساءً/g)).toHaveLength(1);expect(result.text).toContain('ما عدا يوم الأحد');expect(result.text).not.toMatch(/Daily|PM/);
    expect(complete).not.toHaveBeenCalled();
  });
  it('answers maintenance hours directly instead of falling back to a generic recovery reply',async()=>{
    const {strategy:s,complete}=strategy(intent({intent:'repair',product:'jewelry',normalizedQuery:'مواعيد الصيانة'}));
    const result=await s.reply({...base,text:'مواعيد الصيانة'});
    expect(result.reason).toBe('approved_knowledge');expect(result.text).toContain('فروع الصيانة ومواعيد العمل');expect(result.text).not.toContain('وصلتني رسالتك');
    expect(complete).not.toHaveBeenCalled();
  });
  it('treats "which branches?" after a maintenance question as maintenance branches even after older BTC talk',async()=>{
    const {strategy:s}=strategy(intent({intent:'branch',branchMode:'directory',branchDetail:'general',normalizedQuery:'الفروع'}));
    const result=await s.reply({...base,text:'اية الفروع',history:[
      {role:'user',content:'عاوز اشتري سبيكة'},{role:'assistant',content:'أكيد، خدمة منتجات BTC متاحة في الفروع دي:\n\n1. IRAM Nox — New Cairo\n2. TJH Mivida — New Cairo'},
      {role:'user',content:'طيب الصيانة'},{role:'assistant',content:'فروع الصيانة ومواعيد العمل:\n\n1. IRAM ZIA — New Cairo\n2. IRAM Nox — New Cairo'},
    ]});
    expect(result.text).toContain('فروع الصيانة ومواعيد العمل');expect(result.text).not.toContain('TJH Mivida');
  });
  it('adds maintenance hours when a branch is picked from a maintenance list',async()=>{
    const {strategy:s}=strategy();
    const list='فروع الصيانة ومواعيد العمل:\n\n1. IRAM ZIA — New Cairo\n2. IRAM Nox — New Cairo\n3. IRAM Korba — Heliopolis';
    const result=await s.reply({...base,text:'1',history:[{role:'user',content:'مواعيد الصيانة'},{role:'assistant',content:list}]});
    expect(result.text).toContain('IRAM ZIA Test Address');expect(result.text).toContain('مواعيد الصيانة: يوميًا من 1:00 مساءً');
  });
});

describe('explicit locations win over stale context',()=>{
  it('answers a Hurghada question after BTC talk with the Hurghada branches, not an earlier selected branch',async()=>{
    const {strategy:s}=strategy(intent({intent:'branch',branchMode:'directory',branchDetail:'general',branchLabels:['K8','K10','K11'],normalizedQuery:'فيه فروع في الغردقة؟'}));
    const result=await s.reply({...base,text:'في فرع في الغردقة',history:[
      {role:'user',content:'طيب عاوز اشتري سبيكة'},{role:'assistant',content:'أكيد، خدمة منتجات BTC متاحة في الفروع دي:\n\n1. IRAM Nox — New Cairo\n2. TJH Mivida — New Cairo\n3. IRAM Korba — Heliopolis'},
      {role:'user',content:'٣'},{role:'assistant',content:'دي تفاصيل IRAM Korba:\n\nIRAM Korba — Heliopolis\n\nIRAM Korba Test Address'},
    ]});
    for(const name of ['TJH El Kawthar','TJH Kempinski Hotel','TJH Senzo Mall'])expect(result.text).toContain(name);
    expect(result.text).not.toContain('IRAM Korba');expect(result.text).toContain('خدمة منتجات BTC غير متاحة');expect(result.text).toMatch(/^فروعنا في Hurghada:/);
  });
  it('keeps a Tagamo3 directory to the New Cairo records even when the classifier proposes all Greater Cairo branches',async()=>{
    const {strategy:s}=strategy(intent({intent:'branch',product:'jewelry',branchMode:'directory',branchDetail:'general',
      branchLabels:['K3','K9','K7','K6','K1','K5','K2'],normalizedQuery:'اية الفروع في التجمع'}));
    const result=await s.reply({...base,text:'اية الفروع في حاجة في التجمع',history:[{role:'user',content:'عاوز مجوهرات'}]});
    for(const name of ['IRAM ZIA','IRAM Nox','TJH Mivida'])expect(result.text).toContain(name);
    for(const name of ['IRAM Korba','TJH City stars','TJH Maadi','IRAM Arkan'])expect(result.text).not.toContain(name);
    expect(result.text).toMatch(/^أكيد، دي فروع المجوهرات المتاحة في New Cairo:/);
  });
  it('gives the location at once when an area has exactly one branch',async()=>{
    const {strategy:s}=strategy(intent({intent:'branch',product:'jewelry',branchMode:'directory',branchDetail:'general',branchLabels:['K12'],normalizedQuery:'في فرع في الإسكندرية'}));
    const result=await s.reply({...base,text:'في فرع في الاسكندرية',history:[{role:'user',content:'عاوز مجوهرات'}]});
    expect(result.text).toMatch(/^أيوه، عندنا فرع في Alexandria:/);expect(result.text).toContain('IRAM Alex Test Address');expect(result.text).toContain('https://maps.google.com/');
  });
});

describe('human touches',()=>{
  it('stays quiet for reactions and stickers',async()=>{
    for(const type of ['reaction','sticker']){
      const result=await strategy().strategy.reply({...base,type,text:null});
      expect(result).toMatchObject({action:'suppress',reason:'non_verbal_message',text:''});
    }
  });
  it('explains kindly that voice notes cannot be heard, in the conversation language',async()=>{
    const arabic=await strategy().strategy.reply({...base,type:'audio',text:null,history:[{role:'user',content:'عاوز اعرف الفروع'}]});
    expect(arabic).toMatchObject({action:'clarify',reason:'unsupported_message'});expect(arabic.text).toContain('الرسائل الصوتية');expect(arabic.text).not.toMatch(/[a-z]{3,}/i);
    const unknown=await strategy().strategy.reply({...base,type:'image',text:null});
    expect(unknown.text).toContain('الصور');expect(unknown.text).toContain('photos');
  });
  it('welcomes a first contact whose opening message Meta delivered as unreadable, and asks for a resend later',async()=>{
    const first=await strategy().strategy.reply({...base,type:'unsupported',text:null,history:[]});
    expect(first).toMatchObject({action:'clarify',reason:'unsupported_message'});
    expect(first.text).toContain('أهلًا بك في IRAM');expect(first.text).toContain('How can I help you today?');
    expect(first.text).not.toMatch(/confirmed information/i);
    const later=await strategy().strategy.reply({...base,type:'unsupported',text:null,history:[{role:'user',content:'عاوز اعرف مواعيد الفروع'},{role:'assistant',content:'أكيد'}]});
    expect(later.text).toContain('ممكن ترسلها مرة أخرى');expect(later.text).not.toMatch(/[a-z]{3,}/i);
  });
  it('returns the customer salutation',async()=>{
    expect((await strategy().strategy.reply({...base,text:'مساء الخير'})).text).toMatch(/^مساء النور، أهلًا وسهلًا بك في IRAM/);
    expect((await strategy().strategy.reply({...base,text:'السلام عليكم'})).text).toMatch(/^وعليكم السلام ورحمة الله، /);
    expect((await strategy().strategy.reply({...base,text:'Good evening',history:[{role:'assistant',content:'Welcome to IRAM'}]})).text).toMatch(/^Good evening, and welcome back to IRAM/);
  });
  it('accepts a plain "no" as declining to share a name instead of repeating the question',async()=>{
    const pending={state:'collecting' as const,name:null,phone:'201012345678',reason:'human_requested',summary:'Customer wants a call'};
    const result=await strategy().strategy.reply({...base,text:'لاء',followUp:pending,history:[{role:'assistant',content:'يرجى إرسال اسمك لاستكمال طلب المتابعة.'}]});
    expect(result.followUp?.state).toBe('declined');expect(result.text).toContain('اختيارية');
  });
  it('acknowledges a new complaint on an open ticket with empathy and invites details',async()=>{
    const active={state:'ready' as const,name:'Maya',phone:'201012345678',reason:'human_requested',summary:'Customer asked for a call'};
    const {strategy:s}=strategy(intent({intent:'complaint',summary:'مشكلة'}));
    const result=await s.reply({...base,text:'عندي مشكلة معكم',followUp:active});
    expect(result).toMatchObject({action:'handoff',reason:'complaint',followUp:{state:'ready',name:'Maya',phone:'201012345678'}});expect(result.text).toMatch(/^نأسف لسماع ذلك/);
    // The complaint reaches the team on the same ticket, with the earlier request kept.
    expect(result.attentionSummary).toContain('مشكلة');expect(result.attentionSummary).toContain('Customer asked for a call');expect(result.text).toContain('تفاصيل المشكلة');
  });
  it('presents approved English schedules in Arabic without changing times',()=>{
    expect(arabicSchedule(btcHours)).toBe('يوميًا من 12:00 ظهرًا إلى 8:30 مساءً، ما عدا الجمعة من 2:00 مساءً إلى 8:30 مساءً.');
    expect(arabicSchedule(general)).toBe('من السبت إلى الخميس: 11:00 صباحًا إلى 10:00 مساءً، الجمعة: 2:00 مساءً إلى 10:00 مساءً');
    expect(arabicSchedule('Open by appointment only')).toBe('Open by appointment only');
    // Other common ways of writing a schedule, with times kept exactly.
    for(const [english,arabic] of [
      ['Daily from 10:00 AM to 10:00 PM, except Sunday (weekly day off)','يوميًا من 10:00 صباحًا إلى 10:00 مساءً، ما عدا يوم الأحد (إجازة أسبوعية)'],
      ['Sat - Thu: 11am - 11pm, Fri: 2pm - 11pm','من السبت إلى الخميس: 11 صباحًا إلى 11 مساءً، الجمعة: 2 مساءً إلى 11 مساءً'],
      ['Monday to Friday 9:00 AM – 5:00 PM; Saturday and Sunday closed','من الاثنين إلى الجمعة 9:00 صباحًا إلى 5:00 مساءً؛ السبت والأحد مغلق'],
      ['Sun–Thu 10:00-22:00, Fri closed','من الأحد إلى الخميس 10:00 إلى 22:00، الجمعة مغلق'],
      ['Every day 10 AM to midnight','يوميًا 10 صباحًا إلى 12 منتصف الليل'],['Open 24 hours','مفتوح 24 ساعة'],
    ])expect(arabicSchedule(english)).toBe(arabic);
    // Anything it cannot fully translate stays exactly as approved.
    expect(arabicSchedule('Ramadan: 8 PM to 2 AM')).toBe('Ramadan: 8 PM to 2 AM');
  });
});

describe('long conversations keep approved knowledge',()=>{
  it('trims the oldest history, never the approved policy, and keeps the latest turns',()=>{
    const returns:KnowledgeSource={id:'returns',label:'K16',kind:'faq',updatedAt:'2026-12-01',content:JSON.stringify({question:'What is your exchange and returns policy?',answer:'Returns or exchanges follow the specified terms. Visit any official branch during working hours.'})};
    const long='فروع المجوهرات: '+'IRAM Test Branch — City\n'.repeat(40);
    const history=Array.from({length:16},(_,index)=>({role:index%2?'assistant' as const:'user' as const,content:index%2?long:`سؤال رقم ${index}`}));
    const context={...base,text:'الاستبدال',language:'ar' as const,history};
    expect(Buffer.byteLength(JSON.stringify(history),'utf8')).toBeGreaterThan(9000);
    const selection=selectReturnsKnowledge(context,[returns]);
    expect(selection.sources.map(source=>source.label)).toEqual(['K16']);
    const input=JSON.parse(JSON.parse(buildRequest(context,selection.sources,selection.coverage)).input);
    expect(input.history.length).toBeGreaterThanOrEqual(4);expect(input.history.length).toBeLessThan(16);
    expect(input.history.at(-1)).toEqual(history.at(-1));
  });
});

