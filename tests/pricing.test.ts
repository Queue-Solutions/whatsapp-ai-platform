import {describe,it,expect,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {directPriceQuestion} from '../src/modules/ai/pricing';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {MessageContext} from '../src/modules/messaging/types';

// Synthetic catalog: two jewelry-only branches, one with BTC, and the website FAQ.
let order=0;
const branch=(id:string,value:Record<string,unknown>):KnowledgeSource=>({id,label:id,kind:'fact',updatedAt:'2026-12-10',branchOrder:order++,content:JSON.stringify({category:'branch',value:{
  address:`${id} Test Road`,hours:'Daily from 11:00 AM to 10:00 PM',mapsUrl:`https://maps.google.com/?q=${id}`,btcEnabled:false,maintenanceEnabled:false,...value}})});
const website:KnowledgeSource={id:'web',label:'WEB',kind:'faq',updatedAt:'2026-12-10',content:JSON.stringify({question:'Where can I see more designs?',answer:'Visit our website: https://shop.example.com Instagram: https://www.instagram.com/example'})};
const shipping:KnowledgeSource={id:'ship',label:'SHIP',kind:'faq',updatedAt:'2026-12-10',content:JSON.stringify({question:'Do you ship?',answer:'Shipping is available when you order through the website.'})};
const catalog=[
  branch('alpha',{name:'IRAM Alpha',city:'Giza',nameAr:'ارم ألفا',cityAr:'الجيزة'}),
  branch('beta',{name:'TJH Beta',city:'Giza',nameAr:'TJH بيتا',cityAr:'الجيزة'}),
  branch('gamma',{name:'IRAM Gamma',city:'Luxor',nameAr:'ارم جاما',cityAr:'الأقصر',btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:00 PM',btcPhone:'01200000003'}),
  website,shipping,
];
const base:MessageContext={tenantId:'tenant-a',conversationId:'conversation-a',requestKey:'message:price',type:'text',eligible:true,text:'بكام؟',history:[]};
const ledger={reserve:vi.fn(),finish:vi.fn()};
const run=(context:MessageContext,sources=catalog)=>{
  const complete=vi.fn();
  return {complete,decision:new GroundedStrategy(async()=>sources,ledger,{complete}).reply(context)};
};
const numbered=(text:string)=>text.split('\n').filter(line=>/^\d+\. /.test(line));

describe('price questions go to the nearest branch’s sales advisor',()=>{
  it.each([
    ['عايز اعرف الاسعار','ar'],['الشبكة بتتكلف كام؟','ar'],['تمن الدبلة كام','ar'],['What is the price?','en'],['How much does a tennis bracelet cost?','en'],
  ])('%s: explains, links the online shop and lists every branch to pick from',async(text,language)=>{
    const {complete,decision}=run({...base,text,requestKey:`price:${text}`});
    const reply=await decision;
    expect(reply).toMatchObject({action:'answer',reason:'live_price_information'});expect(reply.followUp).toBeUndefined();
    expect(reply.text).toContain('https://shop.example.com');expect(reply.text).not.toContain('instagram');
    expect(reply.text).toMatch(language==='ar'?/مستشار المبيعات.*أقرب فرع/:/sales advisor at your nearest branch/);
    expect(reply.text).toMatch(language==='ar'?/تطلب أونلاين مع خدمة الشحن/:/order online with delivery/);
    expect(reply.text).not.toMatch(/مش متاحة|not available/);
    expect(numbered(reply.text)).toHaveLength(3);expect(complete).not.toHaveBeenCalled();
  });

  it('only offers the website for browsing when no approved source mentions ordering or shipping',async()=>{
    const reply=await run({...base,text:'What is the price?'},catalog.filter(source=>source.id!=='ship')).decision;
    expect(reply.text).toContain('browse our collections on our website');expect(reply.text).not.toMatch(/order online|delivery/);
  });

  it('lists only BTC branches for a gold coin price and leaves out the jewelry shop',async()=>{
    const reply=await run({...base,text:'نص جنيه الدهب بكام؟'}).decision;
    expect(reply.text).toContain('أسعار منتجات BTC');expect(reply.text).not.toContain('shop.example.com');
    expect(reply.text).toContain('ارم جاما');expect(reply.text).not.toMatch(/ألفا|بيتا/);
  });

  it('opens a ticket for the branch at once when the price question already names it',async()=>{
    const reply=await run({...base,text:'سعر الانسيال في فرع ألفا كام؟'}).decision;
    expect(reply).toMatchObject({action:'clarify',reason:'human_requested',followUp:{state:'collecting',name:null,phone:null}});
    expect(reply.text).toContain('مستشار المبيعات في ارم ألفا هيتواصل معاك ويأكد لك السعر');expect(reply.text).toContain('يرجى إرسال اسمك ورقم الهاتف');
    expect(reply.attentionSummary).toContain('طلب سعر: «سعر الانسيال في فرع ألفا كام؟»');expect(reply.attentionSummary).toContain('الفرع المطلوب: ارم ألفا - الجيزة');
  });

  it('explains why after a price question instead of repeating legacy contact collection',async()=>{
    const reply=await run({...base,text:'ليه كده؟',requestKey:'price:why',
      history:[{role:'user',content:'بكام؟'},{role:'assistant',content:'سيتابع أحد ممثلي IRAM طلبك بصورة شخصية.\n\nيرجى إرسال اسمك ورقم الهاتف الأنسب للتواصل.'}],
      followUp:{state:'collecting',name:null,phone:null,reason:'missing_business_information',summary:'السعر غير متاح'}}).decision;
    expect(reply).toMatchObject({action:'answer',reason:'live_price_information'});expect(reply.followUp).toBeUndefined();
    expect(reply.text).toContain('لأن الأسعار بتتغير يوميًا مع سعر الذهب');expect(reply.text).not.toMatch(/يرجى إرسال اسمك|سيتابع أحد ممثلي/);
  });

  it('gives a reason-aware explanation for a genuine missing-information follow-up',async()=>{
    const reply=await new GroundedStrategy(vi.fn(),ledger,{complete:vi.fn()}).reply({...base,text:'ليه كده؟',requestKey:'gap:why',history:[],
      followUp:{state:'collecting',name:null,phone:null,reason:'missing_business_information',summary:'تفاصيل تغليف خاصة غير مؤكدة'}});
    expect(reply.reason).toBe('missing_business_information');expect(reply.followUp?.state).toBe('collecting');
    expect(reply.text).toContain('المعلومة المطلوبة غير متاحة للمساعد الذكي');expect(reply.text).toContain('يرجى إرسال اسمك ورقم الهاتف');
  });

  it('still answers without a list when the knowledge cannot be loaded',async()=>{
    const reply=await new GroundedStrategy(async()=>{throw new Error('down');},ledger,{complete:vi.fn()}).reply({...base,text:'What is the price?'});
    expect(reply).toMatchObject({action:'answer',reason:'live_price_information'});expect(reply.text).toContain('Which branch or area is closest to you?');
  });

  it.each(['السعر غلط واتحاسبت مرتين','I was overcharged','اتمنى حد يرد عليا','My wedding is next month'])('does not treat %s as a price question',text=>{
    expect(directPriceQuestion(text)).toBe(false);
  });

  it('keeps an open ticket instead of replacing it with a new price request',async()=>{
    const reply=await run({...base,text:'سعر الانسيال في فرع ألفا كام؟',followUp:{state:'ready',name:'منى',phone:'201000000000',reason:'human_requested',summary:'Callback'}}).decision;
    expect(reply.reason).toBe('active_followup_exists');expect(reply.followUp).toBeUndefined();
  });
});
