import {describe,expect,it,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {formatReply} from '../src/modules/ai/reply-format';
import {branchTitle,protectBranchNames} from '../src/modules/ai/branch-names';
import {branchSchema} from '../src/modules/knowledge/questionnaire';
import {buildRequest} from '../src/modules/ai/openai';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {MessageContext} from '../src/modules/messaging/types';
import type {LocationResolver} from '../src/modules/ai/branch-location';

const RLM='‏';
let order=0;
function branch(id:string,value:Record<string,unknown>):KnowledgeSource{
  return {id,label:id,kind:'fact',updatedAt:'2026-12-06',branchOrder:order++,content:JSON.stringify({category:'branch',value:{
    address:`${id} Test Road`,hours:'Daily from 11:00 AM to 10:00 PM',mapsUrl:`https://maps.google.com/?q=30.0${order},31.4${order}`,btcEnabled:false,maintenanceEnabled:false,...value}})};
}
// Synthetic names: one matches an existing local Arabic spelling, others are new to the matcher.
const zia=branch('zia',{name:'IRAM ZIA',city:'New Cairo',nameAr:'ارم زيا',cityAr:'القاهرة الجديدة',latitude:'30.03',longitude:'31.47'});
const mivida=branch('mivida',{name:'TJH Mivida',city:'New Cairo',nameAr:'TJH ميفيدا',cityAr:'القاهرة الجديدة',btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:00 PM',btcPhone:'01200000002',latitude:'30.02',longitude:'31.50'});
const lotus=branch('lotus',{name:'IRAM Lotus',city:'Tanta',nameAr:'ارم لوتس',cityAr:'طنطا',btcEnabled:true,btcHours:'Daily from 12:00 PM to 8:00 PM',btcPhone:'01200000003',latitude:'30.79',longitude:'31.00'});
const plain=branch('plain',{name:'TJH Plain',city:'Giza',latitude:'30.01',longitude:'31.21'});
const catalog=[zia,mivida,lotus,plain];
const base:MessageContext={tenantId:'tenant',conversationId:'chat',requestKey:'message:1',type:'text',text:'',history:[],eligible:true};
function strategy(sources=catalog){
  const complete=vi.fn(),ledger={reserve:vi.fn(async()=>({status:'new' as const,id:'r'})),finish:vi.fn()};
  const locations:LocationResolver={pin:vi.fn(async()=>null),area:vi.fn(async()=>({label:'Synthetic area',latitude:30.03,longitude:31.48}))};
  return {complete,strategy:new GroundedStrategy(async()=>sources,ledger,{complete},'whatsapp',locations)};
}
const listLines=(text:string)=>text.split('\n').filter(line=>/^\d+\. /.test(line));

describe('branch names in Arabic conversations',()=>{
  it('lists every branch as "Arabic name - Arabic area", with the right-to-left mark only where a line starts with Latin',async()=>{
    const {strategy:s,complete}=strategy();
    const result=await s.reply({...base,text:'عاوز اعرف فروع المجوهرات'});
    expect(listLines(result.text)).toEqual(['1. ارم زيا - القاهرة الجديدة',`2. ${RLM}TJH ميفيدا - القاهرة الجديدة`,'3. ارم لوتس - طنطا',`4. ${RLM}TJH Plain - Giza`]);
    expect(result.text).not.toMatch(/IRAM ZIA|New Cairo|[⁦-⁩]/);
    expect(complete).not.toHaveBeenCalled();
  });
  it('keeps the English names and the em dash in English conversations',async()=>{
    const result=await strategy().strategy.reply({...base,text:'Show me your jewelry branches'});
    expect(listLines(result.text)).toEqual(['1. IRAM ZIA — New Cairo','2. TJH Mivida — New Cairo','3. IRAM Lotus — Tanta','4. TJH Plain — Giza']);
  });
  it('resolves a number picked from the Arabic list and gives that branch in Arabic',async()=>{
    const {strategy:s}=strategy();
    const directory=await s.reply({...base,text:'عاوز اعرف فروع المجوهرات'});
    const detail=await s.reply({...base,text:'٣',requestKey:'message:2',history:[{role:'user',content:'عاوز اعرف فروع المجوهرات'},{role:'assistant',content:directory.text}]});
    expect(detail.text).toContain('ارم لوتس - طنطا');expect(detail.text).toContain('lotus Test Road');expect(detail.text).not.toContain('IRAM Lotus');
  });
  it('recognises a branch the customer names in Arabic even when the matcher has no built-in spelling for it',async()=>{
    const result=await strategy().strategy.reply({...base,text:'فين فرع ارم لوتس للمجوهرات؟'});
    expect(result.text).toContain('ارم لوتس - طنطا');expect(result.text).toContain('lotus Test Road');
  });
  it('uses the Arabic names in BTC directories and details',async()=>{
    const {strategy:s}=strategy();
    const directory=await s.reply({...base,text:'عاوز اعرف فروع السبائك'});
    expect(listLines(directory.text)).toEqual([`1. ${RLM}TJH ميفيدا - القاهرة الجديدة`,'2. ارم لوتس - طنطا']);
    const detail=await s.reply({...base,text:'ارم لوتس',requestKey:'message:3',history:[{role:'user',content:'عاوز اعرف فروع السبائك'},{role:'assistant',content:directory.text}]});
    expect(detail.text).toContain('دي تفاصيل ارم لوتس:');expect(detail.text).toContain('01200000003');
  });
  it('falls back to the English name and area when no Arabic name is saved',()=>{
    const value=JSON.parse(plain.content).value;
    expect(formatReply(branchTitle(value,true))).toBe('TJH Plain - Giza');
    expect(formatReply(branchTitle({...value,nameAr:'  ',cityAr:''},true))).toBe('TJH Plain - Giza');
  });
});

describe('Arabic reply formatting',()=>{
  it('keeps approved Arabic branch names while the brand elsewhere stays IRAM',()=>{
    const text=formatReply(`أهلًا بك في ارم ✨\n\nدي تفاصيل ${branchTitle(JSON.parse(zia.content).value,true)}`);
    expect(text).toBe('أهلًا بك في IRAM ✨\n\nدي تفاصيل ارم زيا - القاهرة الجديدة');
    expect(text).not.toMatch(/[⁦-⁩]/);
  });
  it('protects Arabic names in model-written text through the intermediate and final formatting passes',()=>{
    const model='أكيد، أقرب فرع هو ارم زيا في القاهرة الجديدة; ومعاه ارم لوتس.';
    const intermediate=formatReply(protectBranchNames(model,catalog),{keepNameMarks:true});
    expect(formatReply(intermediate)).toBe('أكيد، أقرب فرع هو ارم زيا في القاهرة الجديدة\nومعاه ارم لوتس.');
    expect(formatReply(model)).toContain('IRAM زيا');// Without protection the house style would rewrite the brand.
  });
  it('sets right-to-left direction for Arabic lines that start with a Latin word, and leaves English and links alone',()=>{
    expect(formatReply('BTC متاحة في الفرع ده')).toBe(`${RLM}BTC متاحة في الفرع ده`);
    // Unprotected Arabic brand text becomes IRAM, so that line also starts with Latin.
    expect(formatReply('دي الفروع:\n\n1. TJH ميفيدا - القاهرة الجديدة\n2. ارم زيا')).toBe(`دي الفروع:\n\n1. ${RLM}TJH ميفيدا - القاهرة الجديدة\n2. ${RLM}IRAM زيا`);
    expect(formatReply('Here are our branches:\n\n1. TJH Mivida — New Cairo')).toBe('Here are our branches:\n\n1. TJH Mivida — New Cairo');
    expect(formatReply('شكرًا لرسالتك.\n\nThank you for your message.\n1. Branch list')).toBe('شكرًا لرسالتك.\n\nThank you for your message.\n1. Branch list');
    expect(formatReply('الموقع:\nhttps://maps.google.com/?q=30,31')).toBe('الموقع:\nhttps://maps.google.com/?q=30,31');
  });
});

describe('Arabic branch names as data',()=>{
  it('keeps the optional Arabic name and area when a branch is saved and loaded',()=>{
    const parsed=branchSchema.parse({name:'IRAM ZIA',city:'New Cairo',nameAr:'ارم زيا',cityAr:'القاهرة الجديدة',address:'a',hours:'h',mapsUrl:''});
    expect(parsed).toMatchObject({nameAr:'ارم زيا',cityAr:'القاهرة الجديدة'});
    expect(branchSchema.safeParse({name:'x',address:'a',hours:'h',mapsUrl:'',nameAr:'ا'.repeat(201)}).success).toBe(false);
  });
  it('gives the model the exact line to write in the reply language',()=>{
    const arabic=JSON.parse(JSON.parse(buildRequest({...base,text:'عاوز الفروع'},catalog)).input);
    expect(arabic.branchCatalog.map((b:{display:string})=>b.display)).toEqual(['ارم زيا - القاهرة الجديدة','TJH ميفيدا - القاهرة الجديدة','ارم لوتس - طنطا','TJH Plain - Giza']);
    const english=JSON.parse(JSON.parse(buildRequest({...base,text:'Show me your branches'},catalog)).input);
    expect(english.branchCatalog[0].display).toBe('IRAM ZIA — New Cairo');
  });
});
