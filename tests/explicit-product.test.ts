import {describe,expect,it,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {explicitProduct} from '../src/modules/ai/branch-dialogue';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {MessageContext} from '../src/modules/messaging/types';

// Synthetic catalog: two jewelry-only branches and two with BTC / bullion service.
let order=0;
const branch=(id:string,value:Record<string,unknown>):KnowledgeSource=>({id,label:id,kind:'fact',updatedAt:'2026-12-06',branchOrder:order++,content:JSON.stringify({category:'branch',value:{
  address:`${id} Test Road`,hours:'Daily from 11:00 AM to 10:00 PM',mapsUrl:`https://maps.google.com/?q=${id}`,btcEnabled:false,maintenanceEnabled:false,...value}})});
const catalog=[
  branch('jewel-a',{name:'IRAM Alpha',city:'Giza',nameAr:'ارم ألفا',cityAr:'الجيزة'}),
  branch('jewel-b',{name:'TJH Beta',city:'Tanta',nameAr:'TJH بيتا',cityAr:'طنطا'}),
  branch('btc-c',{name:'IRAM Gamma',city:'Luxor',nameAr:'ارم جاما',cityAr:'الأقصر',btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:00 PM',btcPhone:'01200000003'}),
  branch('btc-d',{name:'TJH Delta',city:'Aswan',nameAr:'TJH دلتا',cityAr:'أسوان',btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:00 PM',btcPhone:'01200000004'}),
];
const base:MessageContext={tenantId:'tenant',conversationId:'chat',requestKey:'message:1',type:'text',text:'',history:[],eligible:true};
// The classifier reads the whole chat, so after a jewelry conversation it can carry the old product forward.
function strategy(product:'btc'|'jewelry'|'unknown',language:'ar'|'en',normalizedQuery:string){
  const classifyIntent=vi.fn(async()=>({decision:{intent:'branch' as const,confidence:.95,language,product,branchMode:'directory' as const,branchDetail:'none' as const,
    branchLabels:[],originEvidence:'',originQuery:'',normalizedQuery,analyticsTopic:'',summary:'',risk:'none' as const},input:1,output:1}));
  const complete=vi.fn(),ledger={reserve:vi.fn(async()=>({status:'new' as const,id:'r'})),finish:vi.fn()};
  return {complete,strategy:new GroundedStrategy(async()=>catalog,ledger,{complete,classifyIntent})};
}
const listed=(text:string)=>text.split('\n').filter(line=>/^\d+\. /.test(line)).join('\n');
const jewelryHistory=[{role:'user' as const,content:'فين فروع المجوهرات؟'},{role:'assistant' as const,content:'دي فروع المجوهرات:\n1. ارم ألفا - الجيزة\n2. TJH بيتا - طنطا'}];
const englishJewelryHistory=[{role:'user' as const,content:'Where are your jewelry branches?'},{role:'assistant' as const,content:'Here are our jewelry branches:\n1. IRAM Alpha — Giza\n2. TJH Beta — Tanta'}];

describe('a product the customer names is never asked about again',()=>{
  it.each([
    ['فروع السبايك ؟','فروع السبائك'],
    ['طب فين الفروع اللي فيها سبائك','فروع السبائك'],
    ['عايز اشتري جنيهات دهب، فين؟','فروع BTC'],
    ['فروع ال BTC','فروع BTC'],
  ])('Arabic "%s" after a jewelry chat gets the BTC branches, even when the classifier still says jewelry',async(text,normalizedQuery)=>{
    const {strategy:s,complete}=strategy('jewelry','ar',normalizedQuery);
    const typed=await s.reply({...base,text,history:jewelryHistory});
    expect(typed.reason).not.toBe('branch_product_clarification');
    expect(listed(typed.text)).toMatch(/جاما[\s\S]*دلتا/);expect(listed(typed.text)).not.toMatch(/ألفا|بيتا/);
    // The same words from a voice-note transcript get the same answer.
    const voice=await s.reply({...base,type:'audio',text,history:jewelryHistory,requestKey:'message:2'});
    expect(voice.reason).not.toBe('branch_product_clarification');expect(listed(voice.text)).toBe(listed(typed.text));
    expect(complete).not.toHaveBeenCalled();
  });
  it.each(['Which branches sell bullion?','where can I buy gold bars','BTC branches please'])('English "%s" after a jewelry chat gets the BTC branches',async text=>{
    const {strategy:s}=strategy('jewelry','en','jewelry branches');
    const result=await s.reply({...base,text,history:englishJewelryHistory});
    expect(result.reason).not.toBe('branch_product_clarification');
    expect(listed(result.text)).toMatch(/Gamma[\s\S]*Delta/);expect(listed(result.text)).not.toMatch(/Alpha|Beta/);
  });
  it.each([['فروع المجوهرات فين؟','ar'],['Show me the jewelry branches','en']] as const)('"%s" after a BTC chat gets the jewelry branches, even when the classifier still says BTC',async(text,language)=>{
    const {strategy:s}=strategy('btc',language,language==='ar'?'فروع BTC':'BTC branches');
    const result=await s.reply({...base,text,history:[{role:'user',content:'BTC branches'},{role:'assistant',content:'1. IRAM Gamma — Luxor\n2. TJH Delta — Aswan'}]});
    expect(result.reason).not.toBe('branch_product_clarification');
    expect(listed(result.text)).toMatch(/(Alpha|ألفا)[\s\S]*(Beta|بيتا)/);
  });
  it('still follows the conversation when the customer names no product',async()=>{
    const {strategy:s}=strategy('btc','ar','فروع BTC');
    const result=await s.reply({...base,text:'طب فين الفروع؟',history:[{role:'user',content:'عندكم سبائك؟'},{role:'assistant',content:'أيوه، عندنا خدمة BTC والسبائك.'}]});
    expect(listed(result.text)).toMatch(/جاما[\s\S]*دلتا/);expect(listed(result.text)).not.toMatch(/ألفا|بيتا/);
  });
  it('reads the product from the customer’s own words only when they name exactly one',()=>{
    expect(explicitProduct('فروع السبايك ؟')).toBe('btc');
    expect(explicitProduct('Where can I buy gold bars?')).toBe('btc');
    expect(explicitProduct('فروع المجوهرات')).toBe('jewelry');
    expect(explicitProduct('فين الفروع؟')).toBeNull();
    expect(explicitProduct('jewelry and bullion branches')).toBeNull();
  });
});
