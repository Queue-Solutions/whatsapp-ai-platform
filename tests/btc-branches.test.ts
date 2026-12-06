import {describe,it,expect,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {btcCatalog,btcBranchRecords} from '../src/modules/ai/btc-branches';
import {selectKnowledge} from '../src/modules/ai/knowledge-selection';
import type {KnowledgeSource,AgentDecision} from '../src/modules/ai/contracts';
import type {MessageContext} from '../src/modules/messaging/types';
const names=['IRAM Korba','TJH City stars','IRAM Nox','TJH Mivida','TJH Maadi','IRAM Arkan','IRAM Alex','IRAM Mansoura'];
const cities=['Heliopolis','Nasr City','Fifth Settlement','New Cairo','Maadi','Sheikh Zayed','Roshdy','Mansoura'];
const phones=names.map((_,i)=>`0120000000${i+1}`);
const hours='BTC working hours: Daily from 12:00 PM to 8:30 PM, except Friday from 2:00 PM to 8:30 PM.';
const makeFaq=(answer=names.map((name,i)=>`${name}: ${phones[i]}`).join('\n')+'\n\n'+hours):KnowledgeSource=>({id:'btc-faq',label:'F8',kind:'faq',updatedAt:'2026-09-20',content:JSON.stringify({question:'What information can you provide about your bullion or BTC products?',answer})});
const records:KnowledgeSource[]=[...names,'IRAM ZIA','IRAM El Kawthar'].map((name,i)=>({id:`branch-${i}`,label:`B${i}`,kind:'fact',updatedAt:'2026-09-20',content:JSON.stringify({category:'branch',value:{name:name==='IRAM Mansoura'?'IRAM MANS (Mansoura)':name.toUpperCase(),city:cities[i]??'Other city',address:`${i+1} Fictional Street`,mapsUrl:`https://maps.app.goo.gl/fixture${i}`,phone:'09999999999',hours:'Jewelry hours: 9 AM–10 PM'}})}));
const base:MessageContext={tenantId:'trusted-tenant',conversationId:'test',requestKey:'inbound',type:'text',eligible:true,text:'What are the branches?',history:[{role:'user',content:'BTC'}]};
function fixture(sources=[makeFaq(),...records]){
 const complete=vi.fn(),reserve=vi.fn(),load=vi.fn(async()=>sources);
 return {complete,reserve,load,strategy:new GroundedStrategy(load,{reserve,finish:vi.fn()},{complete})};
}
const numberedLines=(text:string)=>text.split('\n').filter(line=>/^\d+\. /.test(line));
const plain=(line:string)=>line.replace(/\u200f/g,'');
describe('BTC FAQ is the branch eligibility authority',()=>{
 it('renders exactly the eight FAQ branches, excludes jewelry-only branches and never calls the model',async()=>{
  const f=fixture();const decision=await f.strategy.reply(base);
  expect(decision.action).toBe('answer');expect(numberedLines(decision.text)).toEqual(names.map((n,i)=>`${i+1}. ${n} — ${cities[i]}`));
  expect(decision.text).not.toMatch(/ZIA|Kawthar|Fictional|https:|09999999999|0120000000/);
  expect(decision.text).toContain('12:00 PM to 8:30 PM');expect(decision.text).toContain('Friday from 2:00 PM to 8:30 PM');
  expect(decision.text.match(/Reply with a branch/g)).toHaveLength(1);expect(decision.text.match(/BTC service hours:/g)).toHaveLength(1);
  expect(decision.text).toMatch(/^Sure — here are our branches with BTC \/ bullion service:/);
 expect(f.complete).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();expect(f.load).toHaveBeenCalledWith('trusted-tenant');
 });
 it('confirms the customer’s gold-coin request before showing only approved BTC branches',async()=>{
  const f=fixture();const decision=await f.strategy.reply({...base,text:'What branches sell gold coins?',history:[]});
  expect(decision.text).toMatch(/^Yes, IRAM offers gold coins through its BTC \/ bullion service at these branches:/);
  expect(numberedLines(decision.text)).toHaveLength(8);
  expect(f.complete).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();
 });
 it('answers for the active branch instead of expanding a branch-specific BTC question into the full directory',async()=>{
  const f=fixture();const decision=await f.strategy.reply({...base,text:'Does this branch have BTC?',history:[
    {role:'user',content:'What are the working hours for IRAM Arkan?'},
    {role:'assistant',content:'Opening hours for IRAM Arkan: Saturday to Thursday 11:00 AM to 10:00 PM.'},
  ]});
  expect(decision.text).toMatch(/^Yes — BTC \/ bullion service is available at IRAM Arkan\./);
  expect(decision.text).toContain('6 Fictional Street');expect(decision.text).toContain(phones[5]);
  expect(decision.text).toContain('ask me for the full list');expect(numberedLines(decision.text)).toHaveLength(0);
  for(const phone of phones.filter(phone=>phone!==phones[5]))expect(decision.text).not.toContain(phone);
  expect(f.complete).not.toHaveBeenCalled();
 });
 it('understands Egyptian دهب and gives a product-specific confirmation',async()=>{
  const f=fixture();const decision=await f.strategy.reply({...base,text:'ايه الفروع اللي عندها جنيهات دهب؟',history:[]});
  expect(decision.text).toMatch(/^أيوه، جنيهات الذهب متاحة لدى IRAM/);expect(decision.text).toContain('IRAM Nox');expect(decision.text).toContain('TJH Mivida');
  expect(f.complete).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();
 });
 it('answers a standalone Egyptian gold-coin question locally instead of sending it to the model',async()=>{
  const f=fixture();const decision=await f.strategy.reply({...base,text:'بتبيعوا جنيه دهب؟',history:[]});
  expect(decision.text).toMatch(/^أيوه، جنيهات الذهب متاحة لدى IRAM/);
  expect(numberedLines(decision.text)).toHaveLength(8);
  expect(f.complete).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();
 });
 it.each(names.map((name,i)=>[name,i] as const))('joins %s to its own address/map and the BTC-specific FAQ phone',async(name,i)=>{
  const f=fixture();const decision=await f.strategy.reply({...base,text:`Tell me more about ${name}`});
  expect(decision.text).toContain(`${i+1} Fictional Street`);expect(decision.text).toContain(`https://maps.app.goo.gl/fixture${i}`);expect(decision.text).toContain(`BTC phone: ${phones[i]}`);
  expect(decision.text).not.toMatch(/09999999999|9 AM/);for(const phone of phones.filter(p=>p!==phones[i]))expect(decision.text).not.toContain(phone);
  expect(decision.sources.map(s=>s.id)).toEqual(['btc-faq',`branch-${i}`]);expect(f.complete).not.toHaveBeenCalled();
 });
 it.each([['كوربة',0],['سيتي ستارز',1],['نوكس',2],['ميفيدا',3],['المعادي',4],['أركان',5],['الاسكندرية',6],['المنصورة',7]] as const)('resolves the Arabic branch selection %s without switching the BTC phone',async(text,i)=>{
  const decision=await fixture().strategy.reply({...base,text});expect(decision.text).toContain(phones[i]);expect(decision.text).toContain(`https://maps.app.goo.gl/fixture${i}`);
 });
 it.each(['التجمع','التجمع الخامس','القاهرة الجديدة','New Cairo','Fifth Settlement'])('resolves the New Cairo area alias %s to only eligible BTC branches',async text=>{
  const decision=await fixture().strategy.reply({...base,text});
  // Arabic replies separate name and area with " - ", English with " — ".
  const sep=/[\u0600-\u06ff]/.test(text)?' - ':' — ';
  expect(numberedLines(decision.text).map(plain)).toEqual([`1. ${names[2]}${sep}${cities[2]}`,`2. ${names[3]}${sep}${cities[3]}`]);
  expect(decision.text).not.toMatch(/Korba|City stars|Maadi|Arkan|Alex|Mansoura/);
 });
 it.each(['fiftsh settlement','fith settlement','fifth setlement'])('fuzzily resolves a misspelled area without a typo dictionary: %s',async text=>{
  const f=fixture();const decision=await f.strategy.reply({...base,text:`Any branches in ${text}?`});
  expect(numberedLines(decision.text)).toEqual([`1. ${names[2]} — ${cities[2]}`,`2. ${names[3]} — ${cities[3]}`]);
  expect(decision.text).not.toMatch(/Korba|City stars|Maadi|Arkan|Alex|Mansoura/);expect(f.complete).not.toHaveBeenCalled();
 });
 it('resolves a displayed BTC branch number to that branch details',async()=>{
  const f=fixture();
  const directory=await f.strategy.reply({...base,text:'BTC branches in New Cairo'});
  expect(numberedLines(directory.text)).toEqual([`1. ${names[2]} — ${cities[2]}`,`2. ${names[3]} — ${cities[3]}`]);
  const selected=await f.strategy.reply({...base,text:'2',requestKey:'btc-number-selection',history:[{role:'user',content:'BTC branches in New Cairo'},{role:'assistant',content:directory.text}]});
  expect(selected.text).toContain('4 Fictional Street');expect(selected.text).toContain('fixture3');expect(selected.text).toContain(phones[3]);
  expect(selected.text).not.toMatch(/3 Fictional Street|fixture2/);expect(f.complete).not.toHaveBeenCalled();
 });
 it('resolves a second BTC number against the same original directory',async()=>{
  const f=fixture();const directory=await f.strategy.reply({...base,text:'BTC branches'});
  const decision=await f.strategy.reply({...base,text:'3',requestKey:'btc-second-number',history:[
    {role:'user',content:'BTC branches'},{role:'assistant',content:directory.text},{role:'user',content:'2'},
    {role:'assistant',content:`Here are the details for ${names[1]}:\n\n${names[1]} — ${cities[1]}\n\n2 Fictional Street\n\nhttps://maps.app.goo.gl/fixture1`},
  ]});
  expect(decision.text).toContain('3 Fictional Street');expect(decision.text).toContain('fixture2');expect(decision.text).toContain(phones[2]);
  expect(decision.text).not.toMatch(/2 Fictional Street|fixture1/);expect(f.complete).not.toHaveBeenCalled();
 });
 it.each(['Both','Send both locations','ممكن اللوكيشن بتاعهم هما الاتنين'])('returns every previously offered branch location for a plural follow-up: %s',async text=>{
  const f=fixture();const directory=`Branches offering BTC / bullion services:\n\n• ${names[2]} — ${cities[2]}\n• ${names[3]} — ${cities[3]}`;
  const decision=await f.strategy.reply({...base,text,history:[{role:'user',content:'BTC branches in New Cairo'},{role:'assistant',content:directory}]});
  for(const index of [2,3]){
   expect(decision.text).toContain(`${index+1} Fictional Street`);expect(decision.text).toContain(`fixture${index}`);expect(decision.text).toContain(phones[index]);
  }
  expect(decision.text).not.toMatch(/fixture0|fixture1|fixture4|fixture5|fixture6|fixture7/);expect(f.complete).not.toHaveBeenCalled();
 });
 it('uses the saved branch address when localized city labels are only generic Cairo',async()=>{
  const localized=records.map((source,index)=>index===2||index===3?{...source,content:JSON.stringify({category:'branch',value:{
    name:index===2?'IRAM نوكس':'TJH ميفيدا',city:'القاهرة',address:index===2?'نوكس مول، التجمع الخامس':'كمبوند ميفيدا، القاهرة الجديدة',
    mapsUrl:`https://maps.app.goo.gl/fixture${index}`,phone:'09999999999',hours:'Jewelry hours: 9 AM–10 PM',
  }})}:source);
  const decision=await fixture([makeFaq(),...localized]).strategy.reply({...base,text:'فيه فرع في التجمع؟'});
  // Arabic lines that start with a Latin brand carry a right-to-left mark after the number.
  expect(numberedLines(decision.text)).toEqual(['1. \u200fIRAM Nox - القاهرة','2. \u200fTJH Mivida - القاهرة']);
  expect(decision.text).not.toMatch(/Korba|City stars|Maadi|Arkan|Alex|Mansoura/);
 });
 it('keeps a repeated Tagamo3 follow-up scoped to every eligible New Cairo branch',async()=>{
  const classifyIntent=vi.fn(async()=>({decision:{intent:'branch' as const,confidence:.99,language:'ar' as const,product:'btc' as const,
    branchMode:'directory' as const,branchDetail:'general' as const,branchLabels:[],originEvidence:'',originQuery:'',
    normalizedQuery:'كل فروع BTC',analyticsTopic:'فروع BTC',summary:'',risk:'none' as const},input:100,output:20}));
  const complete=vi.fn(),usage={reserve:vi.fn(async()=>({status:'new' as const,id:'reservation'})),finish:vi.fn()};
  const decision=await new GroundedStrategy(async()=>[makeFaq(),...records],usage,{complete,classifyIntent}).reply({...base,text:'ايه منهم في التجمع؟',
    history:[{role:'user',content:'عندكم جنيهات دهب؟'},{role:'assistant',content:'الفروع المتاحة لخدمة BTC والسبائك: IRAM Nox, TJH Mivida'}]});
  expect(numberedLines(decision.text).map(plain)).toEqual([`1. ${names[2]} - ${cities[2]}`,`2. ${names[3]} - ${cities[3]}`]);
  expect(decision.text).not.toMatch(/Korba|City stars|Maadi|Arkan|Alex|Mansoura/);expect(complete).not.toHaveBeenCalled();
 });
 it('does not let a stale classifier branch override the latest explicit BTC city',async()=>{
  const classifyIntent=vi.fn(async()=>({decision:{intent:'branch' as const,confidence:.99,language:'ar' as const,product:'btc' as const,
    branchMode:'detail' as const,branchDetail:'general' as const,branchLabels:['B5'],originEvidence:'',originQuery:'',
    normalizedQuery:'فرع مدينة نصر',analyticsTopic:'فرع مدينة نصر',summary:'',risk:'none' as const},input:100,output:20}));
  const complete=vi.fn(),usage={reserve:vi.fn(async()=>({status:'new' as const,id:'reservation'})),finish:vi.fn()};
  const result=await new GroundedStrategy(async()=>[makeFaq(),...records],usage,{complete,classifyIntent}).reply({...base,text:'فرع مدينة نصر',
    history:[{role:'user',content:'BTC'},{role:'user',content:'فرع اركان'},{role:'assistant',content:'IRAM Arkan — Sheikh Zayed'}]});
  expect(result.text).toContain(phones[1]);expect(result.text).toContain('fixture1');expect(result.text).not.toMatch(new RegExp(`${phones[5]}|fixture5|Arkan`));
  expect(complete).not.toHaveBeenCalled();
 });
 it.each(['Elmaadi','elmaadi','Almaadi','El Maadi'])('resolves the Arabizi branch selection %s on the first turn',async text=>{
  const f=fixture();const decision=await f.strategy.reply({...base,text});
  expect(decision.text).toContain(phones[4]);expect(decision.text).toContain('https://maps.app.goo.gl/fixture4');
  expect(decision.text).not.toContain('Branches offering BTC');expect(f.complete).not.toHaveBeenCalled();
 });
 it('uses the last selected branch for a phone follow-up',async()=>{
  const decision=await fixture().strategy.reply({...base,text:'And the phone number?',history:[{role:'user',content:'BTC'},{role:'user',content:'IRAM Korba'},{role:'assistant',content:'Here are the branch details.'}]});expect(decision.text).toContain(phones[0]);expect(decision.text).not.toContain(phones[1]);
 });
 it('does not silently treat a jewelry-only branch as eligible for BTC',async()=>{
  const decision=await fixture().strategy.reply({...base,text:'IRAM ZIA address and BTC phone'});
  expect(decision.text).toContain('not currently listed as available at IRAM ZIA');expect(decision.text).not.toMatch(/9 Fictional|fixture8|09999999999/);expect(numberedLines(decision.text)).toHaveLength(0);
  expect(decision.text).toContain('show you the branches that do offer it');
 });
 it('does not join NOX to ZIA even when they share a city',async()=>{
  const missingNox=records.filter(s=>s.id!=='branch-2');const decision=await fixture([makeFaq(),...missingNox]).strategy.reply({...base,text:'IRAM Nox'});
  expect(decision.text).toContain(phones[2]);expect(decision.text).toContain('not confirmed');expect(decision.text).not.toMatch(/https:|Fictional/);
 });
 it('does not guess between duplicate branch identities',async()=>{
  const duplicate={...records[0],id:'duplicate',label:'D1',content:JSON.stringify({category:'branch',value:{name:'IRAM Korba (Other site)',address:'Wrong address',mapsUrl:'https://maps.app.goo.gl/wrong'}})};
  const decision=await fixture([makeFaq(),...records,duplicate]).strategy.reply({...base,text:'Korba'});
  expect(decision.text).toContain(phones[0]);expect(decision.text).not.toMatch(/https:|Wrong address|Fictional/);
 });
 it('uses only the matching menu address, even if an FAQ contains another address/link',async()=>{
  const faq=makeFaq(names.map((n,i)=>`${n}: ${phones[i]}`).join('\n')+'\nOld address: 999 Wrong Street https://maps.app.goo.gl/old\n'+hours);
  const decision=await fixture([faq,...records]).strategy.reply({...base,text:'Korba'});
  expect(decision.text).toContain('1 Fictional Street');expect(decision.text).toContain('fixture0');expect(decision.text).not.toContain('999 Wrong');expect(decision.text).not.toContain('/old');
 });
 it('uses current FAQ entries after an edit instead of a previously cached model list',async()=>{
  const f=fixture([makeFaq(`IRAM Korba: ${phones[0]}\n${hours}`),...records]);
  f.reserve.mockResolvedValue({status:'completed',decision:{action:'answer',text:'IRAM ZIA and El Kawthar offer BTC.',reason:'approved_knowledge',sources:[]} as AgentDecision});
  const decision=await f.strategy.reply(base);expect(decision.text).toContain('• IRAM Korba — Heliopolis');expect(numberedLines(decision.text)).toHaveLength(0);expect(decision.text).not.toMatch(/ZIA|Kawthar/);expect(f.reserve).not.toHaveBeenCalled();
 });
 it('keeps ineligible branch records and generic directory FAQs out of other BTC model requests',()=>{
  const generic={...makeFaq(),id:'generic',label:'G1',content:JSON.stringify({question:'Where are your branches?',answer:'IRAM ZIA and IRAM El Kawthar.'})};
  const selected=selectKnowledge({...base,text:'What is the BTC price?'},[makeFaq(),...records,generic]).sources;
  expect(selected).toContainEqual(makeFaq());expect(selected.some(s=>['branch-8','branch-9','generic'].includes(s.id))).toBe(false);
 });
 it('fails closed for malformed or conflicting FAQ rows rather than using the general directory',async()=>{
  for(const sources of [[makeFaq('IRAM Korba: not a phone'),...records],[makeFaq(),{...makeFaq(`IRAM Korba: 01299999999\n${hours}`),id:'conflict'},...records],records]){
   const f=fixture(sources),decision=await f.strategy.reply(base);expect(decision.reason).toBe('missing_business_information');expect(decision.text).not.toMatch(/ZIA|Kawthar/);expect(f.complete).not.toHaveBeenCalled();
  }
 });
 it('parses Arabic digits, bullet rows and spacing while keeping the saved phone association',()=>{
  const catalog=btcCatalog([makeFaq('• IRAM Korba : ٠١٢٠٠٠٠٠٠٠١\n'+hours)]);
  expect(catalog?.entries).toEqual([{name:'IRAM Korba',phone:phones[0]}]);
  expect(btcBranchRecords({name:'IRAM Mansoura',phone:phones[7]},records).map(s=>s.id)).toEqual(['branch-7']);
  expect(btcBranchRecords({name:'ارم كوربة',phone:phones[0]},records).map(s=>s.id)).toEqual(['branch-0']);
 });
});
