import {describe,expect,it,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {explicitProduct} from '../src/modules/ai/branch-dialogue';
import {withTicketBranch} from '../src/modules/ai/sales-enquiry';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {IntentDecision} from '../src/modules/ai/intent-classification';
import type {MessageContext} from '../src/modules/messaging/types';

// Synthetic catalog: three jewelry branches (two in one city), one BTC branch and the website FAQ.
let order=0;
const branch=(id:string,value:Record<string,unknown>):KnowledgeSource=>({id,label:id.toUpperCase(),kind:'fact',updatedAt:'2026-12-10',branchOrder:order++,content:JSON.stringify({category:'branch',value:{
  address:`${id} Test Road`,hours:'Daily from 11:00 AM to 10:00 PM',mapsUrl:`https://maps.google.com/?q=${id}`,btcEnabled:false,maintenanceEnabled:false,...value}})});
const website:KnowledgeSource={id:'web',label:'WEB',kind:'faq',updatedAt:'2026-12-10',content:JSON.stringify({question:'Where can I see more designs?',answer:'Visit our website: https://shop.example.com'})};
const catalog=[
  branch('alpha',{name:'IRAM Alpha',city:'Giza',nameAr:'ارم ألفا',cityAr:'الجيزة'}),
  branch('beta',{name:'TJH Beta',city:'Giza',nameAr:'TJH بيتا',cityAr:'الجيزة'}),
  branch('delta',{name:'IRAM Delta',city:'Tanta',nameAr:'ارم دلتا',cityAr:'طنطا'}),
  branch('gamma',{name:'IRAM Gamma',city:'Luxor',nameAr:'ارم جاما',cityAr:'الأقصر',btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:00 PM',btcPhone:'01200000003'}),
  website,
];
const base:MessageContext={tenantId:'tenant',conversationId:'chat',requestKey:'message:1',type:'text',text:'',history:[],eligible:true};
function classified(intent:IntentDecision['intent'],overrides:Partial<IntentDecision>={}){
  return vi.fn(async()=>({decision:{intent,confidence:.95,language:'en' as const,product:'unknown' as const,branchMode:'none' as const,branchDetail:'none' as const,
    branchLabels:[],originEvidence:'',originQuery:'',normalizedQuery:'request',analyticsTopic:'',summary:'',risk:'none' as const,...overrides},input:1,output:1}));
}
function strategy(classifyIntent?:ReturnType<typeof classified>){
  const complete=vi.fn(),ledger={reserve:vi.fn(async()=>({status:'new' as const,id:'r'})),finish:vi.fn()};
  return {complete,strategy:new GroundedStrategy(async()=>catalog,ledger,classifyIntent?{complete,classifyIntent}:{complete})};
}
const pricePrompt=async(text='بكام الشبكة؟')=>{
  const reply=await strategy().strategy.reply({...base,text});
  return [{role:'user' as const,content:text},{role:'assistant' as const,content:reply.text}];
};

describe('the branch the customer picks after a price question',()=>{
  it('still opens the ticket when the price reply used the earlier wording',async()=>{
    const [question,prompt]=await pricePrompt();
    const legacy={...prompt,content:prompt.content.replace(/مسؤول المبيعات/g,'مستشار المبيعات')};
    expect(legacy.content).toContain('مستشار المبيعات');
    const reply=await strategy().strategy.reply({...base,text:'2',history:[question,legacy]});
    expect(reply).toMatchObject({action:'clarify',reason:'human_requested',followUp:{state:'collecting'}});
    expect(reply.text).toMatch(/^تمام، مسؤول المبيعات في TJH بيتا/);
  });
  it.each([['2','TJH بيتا - الجيزة'],['٣','ارم دلتا - طنطا'],['فرع دلتا','ارم دلتا - طنطا'],['بيتا','TJH بيتا - الجيزة']])('%s opens a ticket for that branch',async(pick,expected)=>{
    const history=await pricePrompt();
    const {strategy:s,complete}=strategy();
    const reply=await s.reply({...base,text:pick,history});
    expect(reply).toMatchObject({action:'clarify',reason:'human_requested',followUp:{state:'collecting'}});
    expect(reply.text).toMatch(/^تمام، مسؤول المبيعات في .+ هيتواصل معاك ويأكد لك السعر\./);expect(reply.text).toContain('يرجى إرسال اسمك ورقم الهاتف');
    expect(reply.attentionSummary).toBe(`طلب سعر: «بكام الشبكة؟». الفرع المطلوب: ${expected}`);
    expect(complete).not.toHaveBeenCalled();
  });

  it('narrows a city with several branches to a short list, and the next number still opens the ticket',async()=>{
    const history=await pricePrompt();
    const narrowed=await strategy().strategy.reply({...base,text:'الجيزة',history});
    expect(narrowed.reason).toBe('live_price_information');
    expect(narrowed.text.replace(/[\u200e\u200f\u2066-\u2069]/g,'').split('\n').filter(line=>/^\d+\. /.test(line))).toEqual(['1. ارم ألفا - الجيزة','2. TJH بيتا - الجيزة']);
    const reply=await strategy().strategy.reply({...base,text:'1',history:[...history,{role:'user',content:'الجيزة'},{role:'assistant',content:narrowed.text}]});
    expect(reply.attentionSummary).toBe('طلب سعر: «بكام الشبكة؟». الفرع المطلوب: ارم ألفا - الجيزة');
  });

  it('answers a new question normally instead of treating it as a pick',async()=>{
    const history=await pricePrompt();
    const reply=await strategy().strategy.reply({...base,text:'فين عنوان فرع ألفا بالظبط؟',history});
    expect(reply.followUp).toBeUndefined();expect(reply.reason).not.toBe('human_requested');
  });

  it('only accepts a pick right after the prompt',async()=>{
    const history=[...await pricePrompt(),{role:'user' as const,content:'شكرا'},{role:'assistant' as const,content:'العفو! أي خدمة تانية؟'}];
    const reply=await strategy().strategy.reply({...base,text:'فرع دلتا',history});
    expect(reply.reason).not.toBe('human_requested');
  });

  it('carries the follow-up language and branch to the completed ticket',async()=>{
    const history=await pricePrompt('How much is an engagement ring?');
    const reply=await strategy().strategy.reply({...base,text:'3',history});
    expect(reply.text).toMatch(/^Great, a sales advisor at IRAM Delta will contact you to confirm the price\./);
    expect(reply.attentionSummary).toBe('Price request: «How much is an engagement ring?». Branch: IRAM Delta — Tanta');
  });
});

describe('product questions name the item, never ask jewelry or BTC',()=>{
  it.each([
    'I\'m looking for tennis bracelet','No I mean a diamond tennis bracelet','عندكم شبكات سوليتير؟','عايز دبل','في انسيالات دهب؟','عايز حلق','عندكم تونزات؟','في كوليهات؟',
    'عايزة تعليقة اسم','شارمز','عندكم أساور؟','سلسلة دهب',
  ])('%s is jewelry',text=>{expect(explicitProduct(text)).toBe('jewelry');});
  it.each(['عايز سبيكة 5 جرام','جنيه دهب','نص جنيه','ربع جنيه ذهب','gold bars','gold coins','سبايك BTC'])('%s is BTC',text=>{expect(explicitProduct(text)).toBe('btc');});

  it('sends a product question to the sales advisor flow, with the shop and branches',async()=>{
    const {strategy:s,complete}=strategy(classified('product_enquiry',{normalizedQuery:'Looking for a tennis bracelet',product:'unknown'}));
    const reply=await s.reply({...base,text:'I\'m looking for tennis bracelet'});
    expect(reply.reason).toBe('live_price_information');
    expect(reply.text).toContain('sales advisor at your nearest branch will confirm availability');expect(reply.text).toContain('https://shop.example.com');
    expect(reply.text).not.toMatch(/jewelry or BTC|BTC or bullion|which one/i);expect(complete).not.toHaveBeenCalled();
  });

  it('answers a gold-coin availability question from the BTC branches, not the sales flow',async()=>{
    const {strategy:s}=strategy(classified('product_enquiry',{normalizedQuery:'هل عندكم جنيهات دهب؟',language:'ar',product:'btc'}));
    const reply=await s.reply({...base,text:'عندكم جنيهات دهب؟'});
    expect(reply.reason).not.toBe('live_price_information');expect(reply.text).toContain('ارم جاما');
  });

  it('opens the ticket at once when an availability question names a branch',async()=>{
    const {strategy:s}=strategy(classified('product_enquiry',{normalizedQuery:'هل الانسيال متاح في فرع ألفا؟',language:'ar',product:'jewelry'}));
    const reply=await s.reply({...base,text:'الانسيال ده موجود في فرع ألفا؟'});
    expect(reply).toMatchObject({reason:'human_requested',followUp:{state:'collecting'}});
    expect(reply.text).toContain('ويأكد لك التوافر');
    expect(reply.attentionSummary).toBe('استفسار عن منتج: «الانسيال ده موجود في فرع ألفا؟». الفرع المطلوب: ارم ألفا - الجيزة');
  });
});

describe('a ticket names the branch the customer is asking about',()=>{
  it('adds the branch named in the request to the ticket summary',async()=>{
    const {strategy:s}=strategy(classified('human_followup',{language:'ar',summary:'العميل عايز حد يكلمه بخصوص شبكة'}));
    const reply=await s.reply({...base,text:'عايز حد من فرع دلتا يكلمني بخصوص شبكة'});
    expect(reply.followUp?.state).toBe('collecting');
    expect(reply.attentionSummary).toBe('العميل عايز حد يكلمه بخصوص شبكة\nالفرع: ارم دلتا - طنطا');
  });

  it('uses a branch picked from the list just before',()=>{
    const context={...base,text:'2',history:[{role:'assistant' as const,content:'Here are our branches:\n1. IRAM Alpha — Giza\n2. TJH Beta — Giza'}]};
    expect(withTicketBranch(context,{action:'handoff',reason:'human_requested',text:'',sources:[],attentionSummary:'Callback request'},catalog).attentionSummary)
      .toBe('Callback request\nBranch: TJH Beta — Giza');
  });

  it('does not repeat a branch the summary already names, guess between several, or reach back to an old turn',()=>{
    const decision={action:'handoff' as const,reason:'complaint',text:'',sources:[],attentionSummary:'Rude staff at IRAM Delta'};
    expect(withTicketBranch({...base,text:'The staff at IRAM Delta were rude'},decision,catalog).attentionSummary).toBe('Rude staff at IRAM Delta');
    expect(withTicketBranch({...base,text:'Giza branches were closed'},{...decision,attentionSummary:'Closed'},catalog).attentionSummary).toBe('Closed');
    const old=[{role:'user' as const,content:'Where is IRAM Delta?'},{role:'assistant' as const,content:'IRAM Delta address'},
      ...Array.from({length:4},(_,index)=>({role:(index%2?'assistant':'user') as 'user'|'assistant',content:`message ${index}`}))];
    expect(withTicketBranch({...base,text:'Please call me',history:old},{...decision,attentionSummary:'Callback'},catalog).attentionSummary).toBe('Callback');
  });
});
