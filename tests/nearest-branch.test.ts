import {describe,it,expect,vi} from 'vitest';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {continuesNearestBranch,nearestBranchReply} from '../src/modules/ai/nearest-branch';
import {bareProductChoice} from '../src/modules/ai/conversation-context';
import {branchScope,matchingBranches} from '../src/modules/ai/branch-scope';
import {GeoLocations,coordinates,distanceKm,type LocationResolver} from '../src/modules/ai/branch-location';
import {parseWebhook} from '../src/modules/whatsapp/parser';
import type {KnowledgeSource} from '../src/modules/ai/contracts';
import type {MessageContext} from '../src/modules/messaging/types';
const branch=(id:string,name:string,city:string,latitude:string,longitude:string):KnowledgeSource=>({id,kind:'fact',label:id,updatedAt:'2026-09-20',content:JSON.stringify({category:'branch',value:{name,city,latitude,longitude,address:`${id} Test Road`,mapsUrl:`https://maps.google.com/?q=${latitude},${longitude}`}})});
const branches=[branch('b1','IRAM Korba','Heliopolis','30.09','31.32'),branch('b2','TJH City Stars','Nasr City','30.07','31.35'),branch('b3','Jewelry Only','Obour city','30.1914','31.450548')];
const faq:KnowledgeSource={id:'f8',label:'F8',kind:'faq',updatedAt:'2026-09-20',content:JSON.stringify({question:'What information can you provide about your bullion or BTC products?',answer:'IRAM Korba: 01200000001\nTJH City Stars: 01200000002\nBTC working hours: Daily from 12:00 PM to 8:30 PM, except Friday from 2:00 PM to 8:30 PM.'})};
const maintenance:KnowledgeSource={id:'maintenance',label:'F7',kind:'faq',updatedAt:'2026-09-20',content:JSON.stringify({question:'What technical care, maintenance, or repair services do you offer?',answer:`Technical Care working hours and available branches:
Daily from 1:00 PM to 9:00 PM.
Available branches:
1. IRAM KORBA (Heliopolis)
2. IRAM NOX (Fifth Settlement)
3. IRAM ZIA (South 90th Street)
4. IRAM ARKAN (Sheikh Zayed)
5. IRAM ALEX (Roshdy)
6. Hurghada
You may drop off the product at any of our other branches for maintenance and collect it later from the same branch.`})};
const base:MessageContext={type:'text',text:'What’s the nearest one for me ?',tenantId:'tenant-a',conversationId:'c1',requestKey:'message:1',history:[{role:'user',content:'BTC'},{role:'assistant',content:'For BTC, these are the branches offering this service: IRAM Korba, TJH City Stars.'}]};
const cityHistory:MessageContext['history']=[...base.history!,{role:'user',content:base.text!},{role:'assistant',content:'Which city or area are you in? Or share your WhatsApp location or a Google Maps pin so I can find a nearby BTC branch.'}];
function fixture(sources=[faq,...branches]){
  const locations:LocationResolver={pin:vi.fn(async text=>coordinates(text)),area:vi.fn(async()=>({label:'Al-Obour',latitude:30.1914,longitude:31.450548}))};
  const complete=vi.fn(),reserve=vi.fn(),load=vi.fn(async()=>sources);
  return {locations,complete,reserve,load,strategy:new GroundedStrategy(load,{reserve,finish:vi.fn()},{complete},'whatsapp',locations)};
}
const classifiedNearest=(normalizedQuery:string,originEvidence='',originQuery='')=>({
  intent:'nearest_branch' as const,confidence:.99,language:'en' as const,product:'btc' as const,branchMode:'nearest' as const,risk:'none' as const,
  branchDetail:'none' as const,branchLabels:[],originEvidence,originQuery,normalizedQuery,analyticsTopic:'nearest BTC branch',summary:'',
});
function classifiedFixture(normalizedQuery:string,locations?:LocationResolver,originEvidence='',originQuery=''){
  const resolver=locations??{pin:vi.fn(async text=>coordinates(text)),area:vi.fn(async()=>({label:'Al-Obour',latitude:30.1914,longitude:31.450548}))};
  const classifyIntent=vi.fn(async()=>({decision:classifiedNearest(normalizedQuery,originEvidence,originQuery),input:180,output:35}));
  const complete=vi.fn(),reserve=vi.fn(async()=>({status:'new' as const,id:'intent-reservation'})),finish=vi.fn();
  const strategy=new GroundedStrategy(async()=>[faq,...branches],{reserve,finish},{complete,classifyIntent},'whatsapp',resolver);
  return {strategy,locations:resolver,classifyIntent,complete,reserve,finish};
}
describe('nearest branch conversation',()=>{
  it.each(['What’s the nearest one for me ?','Which is closest?','أقرب واحد ليا؟'])('asks for origin immediately while preserving BTC: %s',async text=>{
    const f=fixture(),result=await f.strategy.reply({...base,text});
    expect(branchScope({...base,text},[faq,...branches])).toBe('detail');
    expect(result.reason).toBe('nearest_branch_location');expect(result.text).toContain('BTC');expect(result.text).not.toMatch(/clarify your request|jewelry or/);
    expect(f.complete).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();expect(f.locations.area).not.toHaveBeenCalled();
  });
  it('never matches City Stars from the generic word city',()=>{
    expect(matchingBranches('Obour city',branches.slice(0,2))).toEqual([]);
    expect(matchingBranches('city',branches)).toEqual([]);
    expect(matchingBranches('City Stars',branches).map(s=>s.id)).toEqual(['b2']);
    expect(matchingBranches('Nasr City',branches).map(s=>s.id)).toEqual(['b2']);
  });
  it('geocodes an origin, measures eligible branches, and only sends details when selected',async()=>{
    const f=fixture(),result=await f.strategy.reply({...base,text:'Obour city',history:cityHistory});
    expect(f.locations.area).toHaveBeenCalledWith('Obour city',expect.any(Array));
    expect(result.text).toContain('straight-line');expect(result.text).toContain('approximate area centre');expect(result.text).toContain('OpenStreetMap');
    expect(result.text).not.toMatch(/Jewelry Only|Test Road|0120000000|https:/);
    const ranked=branches.slice(0,2).map(s=>({name:JSON.parse(s.content).value.name,distance:distanceKm({latitude:30.1914,longitude:31.450548},JSON.parse(s.content).value)})).sort((a,b)=>a.distance-b.distance);
    expect(result.text.indexOf(ranked[0].name)).toBeLessThan(result.text.indexOf(ranked[1].name));
    expect(f.complete).not.toHaveBeenCalled();expect(f.load).toHaveBeenCalledWith('tenant-a');
    const detail=await f.strategy.reply({...base,text:'TJH City Stars',history:[...cityHistory!,{role:'user',content:'Obour city'},{role:'assistant',content:result.text}]});
    expect(detail.text).toContain('b2 Test Road');expect(detail.text).toContain('01200000002');expect(detail.text).toContain('https://maps.google.com/');
  });
  it('extracts an area from a natural full request instead of asking for it again',async()=>{
    const f=fixture(),text='Thanks, what if im at obour city what would be the nearest branch for me that delivers BTC services ?';
    const result=await f.strategy.reply({...base,text,history:[]});
    expect(f.locations.area).toHaveBeenCalledWith('obour city',expect.any(Array));
    expect(result.text).toContain('straight-line');expect(result.reason).toBe('approved_knowledge');expect(f.complete).not.toHaveBeenCalled();
  });
  it.each([
    ['Told u, obour city !','obour city'],
    ['I already told you: Obour city.','Obour city'],
    ['قلتلك، مدينة العبور!','مدينة العبور'],
  ])('removes conversational correction text before geocoding: %s',async(text,expected)=>{
    const f=fixture(),result=await f.strategy.reply({...base,text,history:cityHistory});
    expect(f.locations.area).toHaveBeenCalledWith(expected,expect.any(Array));
    expect(result.reason).toBe('approved_knowledge');expect(f.complete).not.toHaveBeenCalled();
  });
  it('uses a native WhatsApp pin without sending it to a geocoder',async()=>{
    const f=fixture(),result=await f.strategy.reply({...base,type:'location',text:'geo:30.09,31.32',history:cityHistory});
    expect(result.text).toContain('IRAM Korba — Heliopolis — less than 1 km');expect(result.text).not.toContain('area centre');expect(f.locations.area).not.toHaveBeenCalled();
  });
  it('asks product first, then recovers the origin after the product answer',async()=>{
    const f=fixture();const question=await f.strategy.reply({...base,text:'Nearest branch in Obour city',history:[]});
    expect(question.reason).toBe('branch_product_clarification');
    const result=await f.strategy.reply({...base,text:'BTC',history:[{role:'user',content:'Nearest branch in Obour city'},{role:'assistant',content:question.text}]});
    expect(result.text).toContain('straight-line');expect(f.locations.area).toHaveBeenCalledWith('Obour city',expect.any(Array));
  });
  it('continues the original nearest request after a jewelry answer instead of listing every branch',async()=>{
    const f=fixture(),original='ايه اقرب فرع ليا لو انا في مصر الجديدة دلوقتي؟';
    const question=await f.strategy.reply({...base,text:original,history:[]});
    expect(question.reason).toBe('branch_product_clarification');
    const result=await f.strategy.reply({...base,text:'مجوهرات',requestKey:'message:jewelry-nearest',history:[{role:'user',content:original},{role:'assistant',content:question.text}]});
    expect(result.reason).toBe('approved_knowledge');expect(result.text).toContain('IRAM Korba - Heliopolis - أقل من 1 كم');
    expect(result.text).not.toContain('فروع المجوهرات:');expect(f.locations.area).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();
  });
  it.each(['مصر الجديدة','هليوبوليس'])('resolves the known Heliopolis area from approved branch records without external geocoding: %s',async area=>{
    const f=fixture();vi.mocked(f.locations.area).mockResolvedValue(null);
    const text=`ايه اقرب فرع مجوهرات لو انا في ${area}؟`;
    const result=await f.strategy.reply({...base,text,requestKey:`message:${area}`,history:[]});
    expect(result.reason).toBe('approved_knowledge');expect(result.text).toContain('IRAM Korba - Heliopolis - أقل من 1 كم');
    expect(f.locations.area).not.toHaveBeenCalled();expect(f.complete).not.toHaveBeenCalled();
  });
  it('returns every eligible BTC branch registered in Tagamo3 before global distance ranking',async()=>{
    const localBranches=[branch('nox','IRAM Nox','Fifth Settlement','30.02','31.49'),branch('mivida','TJH Mivida','New Cairo','30.01','31.48'),branch('korba','IRAM Korba','Heliopolis','30.09','31.32')];
    const localFaq:KnowledgeSource={...faq,content:JSON.stringify({question:'What information can you provide about your bullion or BTC products?',answer:'IRAM Nox: 01200000001\nTJH Mivida: 01200000002\nIRAM Korba: 01200000003\nBTC working hours: Daily from 12:00 PM to 8:30 PM.'})};
    const locations:LocationResolver={pin:vi.fn(),area:vi.fn()};
    const strategy=new GroundedStrategy(async()=>[localFaq,...localBranches],{reserve:vi.fn(),finish:vi.fn()},{complete:vi.fn()},'whatsapp',locations);
    const result=await strategy.reply({...base,text:'ايه اقرب فرع للتجمع الخامس؟',requestKey:'nearest:tagamo3',history:[{role:'user',content:'BTC'}]});
    expect(result.text.split('\n').filter(line=>/^\d+\. /.test(line))).toEqual(['1. \u200fIRAM Nox - Fifth Settlement','2. \u200fTJH Mivida - New Cairo']);
    expect(result.text).not.toContain('IRAM Korba');expect(locations.pin).not.toHaveBeenCalled();expect(locations.area).not.toHaveBeenCalled();
  });
  it('keeps a typed area in nearest-branch recovery after an unsuccessful location prompt',async()=>{
    const f=fixture();vi.mocked(f.locations.area).mockResolvedValue(null);
    const history:MessageContext['history']=[
      {role:'user',content:'ايه اقرب فرع ليا لو انا في مصر الجديدة؟'},
      {role:'assistant',content:'هل ترغب في الاستفسار عن المجوهرات أم منتجات BTC؟'},
      {role:'user',content:'مجوهرات'},
      {role:'assistant',content:'لم أتمكن من تحديد هذه المنطقة بشكل مؤكد. يرجى إرسال موقعك عبر واتساب أو رابط دبوس Google Maps لمقارنة المسافات.'},
    ];
    const result=await f.strategy.reply({...base,text:'مصر الجديدة',requestKey:'message:area-retry',history});
    expect(result.reason).toBe('approved_knowledge');expect(result.text).toContain('IRAM Korba - Heliopolis - أقل من 1 كم');
    expect(f.locations.area).not.toHaveBeenCalled();expect(f.complete).not.toHaveBeenCalled();
  });
  it('ranks only branches approved for the active maintenance service',async()=>{
    const eligible=[
      branch('repair-korba','IRAM الكربه','مصر الجديدة','30.09','31.32'),
      branch('repair-nox','IRAM نوكس','القاهرة الجديدة','30.02','31.49'),
      branch('repair-zia','IRAM زيا','القاهرة الجديدة','30.01','31.48'),
      branch('repair-arkan','IRAM اركان','الشيخ زايد','30.01','30.97'),
      branch('repair-alex','IRAM الاسكندرية','الاسكندرية','31.24','29.96'),
      branch('repair-hurghada','الغردقة','الغردقة','27.26','33.81'),
    ];
    const ineligible=branch('jewelry-maadi','TJH Maadi','Maadi','30.13','31.33');
    const locations:LocationResolver={pin:vi.fn(async text=>coordinates(text)),area:vi.fn(async()=>({label:'Ain Shams',latitude:30.13,longitude:31.33}))};
    const complete=vi.fn(),reserve=vi.fn();
    const strategy=new GroundedStrategy(async()=>[maintenance,...eligible,ineligible],{reserve,finish:vi.fn()},{complete},'whatsapp',locations);
    const history:MessageContext['history']=[
      {role:'user',content:'عايز أصلح سلسلة'},
      {role:'assistant',content:'مواعيد العناية الفنية والصيانة:\n\nالفروع المتاحة:\n• IRAM Korba\n• IRAM Nox\n• IRAM Zia\n• IRAM Arkan\n• IRAM Alex\n• Hurghada'},
    ];
    const result=await strategy.reply({...base,text:'ايه اقرب واحد ليا لو انا في عين شمس؟',requestKey:'message:maintenance-nearest',history});
    expect(result.reason).toBe('approved_knowledge');expect(result.text).toContain('أقرب فرع للصيانة');expect(result.text).toContain('IRAM الكربه');
    expect(result.text).not.toContain('TJH Maadi');expect(result.sources.some(source=>source.id==='jewelry-maadi')).toBe(false);
    expect(locations.area).toHaveBeenCalledWith('عين شمس',expect.any(Array));expect(complete).not.toHaveBeenCalled();expect(reserve).not.toHaveBeenCalled();
  });
  it('includes jewelry-only branches when the customer explicitly switches to jewelry',async()=>{
    const f=fixture(),result=await f.strategy.reply({...base,text:'Nearest jewelry branch in Obour city'});
    expect(result.text).toContain('Jewelry Only — Obour city — less than 1 km');
  });
  it('does not silently claim complete coverage with missing branch coordinates',async()=>{
    const missing={...branches[1],content:JSON.stringify({category:'branch',value:{name:'TJH City Stars',city:'',address:'Missing coordinates',mapsUrl:''}})};
    const f=fixture([faq,branches[0],missing]),result=await f.strategy.reply({...base,text:'Obour city',history:cityHistory});
    expect(result.text).toContain('could be closer');expect(result.text).not.toContain('TJH City Stars');
  });
  it('locates a branch whose Maps link has no coordinates by its saved city and marks it approximate',async()=>{
    const alex={id:'alex',kind:'fact' as const,label:'alex',updatedAt:'2026-09-20',content:JSON.stringify({category:'branch',value:{name:'IRAM Alex',city:'Alexandria',address:'10 Syria Street',mapsUrl:'https://maps.app.goo.gl/place-without-coordinates'}})};
    const area=vi.fn(async(text:string)=>text==='Alexandria'?{label:'Alexandria',latitude:31.2,longitude:29.92}:null);
    const locations:LocationResolver={pin:vi.fn(async text=>coordinates(text)),area};
    const complete=vi.fn(),f={complete,strategy:new GroundedStrategy(async()=>[branches[0],branches[2],alex],{reserve:vi.fn(),finish:vi.fn()},{complete},'whatsapp',locations)};
    const result=await f.strategy.reply({...base,type:'location',text:'geo:31.2289,29.9512',history:[{role:'user',content:'عاوز اعرف اقرب فرع مجوهرات'},{role:'assistant',content:'في أي مدينة أو منطقة تتواجد؟ يمكنك أيضًا إرسال موقعك عبر واتساب أو رابط دبوس Google Maps لتحديد أقرب فرع للمجوهرات.'}]});
    expect(result.text).toMatch(/^أقرب فرع للمجوهرات لموقعك هو IRAM Alex/);
    expect(result.text).toContain('1. \u200fIRAM Alex - Alexandria');expect(result.text).toContain('(تقريبي)');
    expect(area).toHaveBeenCalledWith('Alexandria',expect.any(Array));expect(area).not.toHaveBeenCalledWith(expect.stringContaining('31.2289'),expect.anything());
    expect(f.complete).not.toHaveBeenCalled();
  });
  it('asks for a pin on ambiguous or unavailable geocoding instead of invoking the model',async()=>{
    const f=fixture();vi.mocked(f.locations.area).mockResolvedValue(null);
    const result=await f.strategy.reply({...base,text:'Obour city',history:cityHistory});
    expect(result.action).toBe('clarify');expect(result.text).toContain('Google Maps pin');expect(result.text).not.toContain('City Stars');expect(f.complete).not.toHaveBeenCalled();
  });
  it('does not carry a proximity request into an unrelated price question',async()=>{
    const f=fixture();f.reserve.mockResolvedValue({status:'reserved'});
    await f.strategy.reply({...base,text:'What is the gold price?',history:cityHistory});
    expect(f.locations.area).not.toHaveBeenCalled();
  });
  it('retains tenant source loading and the existing ineligible guard',async()=>{
    const f=fixture(),result=await f.strategy.reply({...base,eligible:false});
    expect(result.action).toBe('suppress');expect(f.load).not.toHaveBeenCalled();expect(f.locations.area).not.toHaveBeenCalled();
  });
});
describe('location provider boundaries',()=>{
  it('uses place coordinates, never map viewport or untrusted URLs',()=>{
    expect(coordinates('https://www.google.com/maps/place/Test/@1,2,12z/data=!3d30.1!4d31.2')).toEqual({latitude:30.1,longitude:31.2});
    for(const input of ['https://www.google.com/maps/@1,2,12z','https://evil.test/?q=30,31','https://google.com.evil.test/maps?q=30,31','https://user:pass@maps.google.com/?q=30,31','geo:91,0','geo:0,181'])expect(coordinates(input)).toBeNull();
  });
  it('follows only bounded Google Maps redirects and caches successful public pins',async()=>{
    const fetcher=vi.fn().mockResolvedValue(new Response(null,{status:302,headers:{location:'https://www.google.com/maps/place/Test/data=!3d30!4d31'}}));
    const locations=new GeoLocations(fetcher);expect(await locations.pin('https://maps.app.goo.gl/test')).toEqual({latitude:30,longitude:31});
    await locations.pin('https://maps.app.goo.gl/test');expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockResolvedValue(new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}}));
    expect(await locations.pin('https://maps.app.goo.gl/other')).toBeNull();expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('rejects similar place names and conflicting same-name cities',async()=>{
    const feature=(name:string,lat:number)=>({type:'Feature',geometry:{type:'Point',coordinates:[31,lat]},properties:{name,type:'city'}});
    const fetcher=vi.fn();
    fetcher.mockResolvedValue(Response.json({features:[feature('High City Al Obour Compound',30)]}));
    expect(await new GeoLocations(fetcher).area('Obour city',[{latitude:30,longitude:31}])).toBeNull();
    fetcher.mockResolvedValue(Response.json({features:[feature('Al-Obour',30),feature('Al-Obour',31)]}));
    expect(await new GeoLocations(fetcher).area('Obour city',[{latitude:30,longitude:31}])).toBeNull();
    fetcher.mockResolvedValue(Response.json({features:[feature('Al-Obour',30)]}));
    expect(await new GeoLocations(fetcher).area('Obour city',[{latitude:30,longitude:31}])).toMatchObject({latitude:30,longitude:31});
    expect(fetcher.mock.calls.at(-1)?.[0].searchParams.get('lang')).toBe('en');
    fetcher.mockResolvedValue(Response.json({features:[feature('العبور',30)]}));
    expect(await new GeoLocations(fetcher).area('مدينة العبور',[{latitude:30,longitude:31}])).toMatchObject({latitude:30,longitude:31});
    expect(fetcher.mock.calls.at(-1)?.[0].searchParams.has('lang')).toBe(false);
  });
  it('never sends unresolved pins, URLs or coordinates to city search',async()=>{
    const fetcher=vi.fn(),locations=new GeoLocations(fetcher);
    for(const text of ['https://maps.app.goo.gl/private-pin','geo:30,31','30.123,31.456','91,181'])expect(await locations.area(text,[{latitude:30,longitude:31}])).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('validates native coordinates without retaining arbitrary location payload fields',()=>{
    const payload=(location:unknown)=>({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:'9001'},messages:[{id:'loc1',from:'201000000001',timestamp:'1789900000',type:'location',location}]}}]}]});
    const parsed=parseWebhook(payload({latitude:30,longitude:31,name:'Ignored untrusted location name'}));
    expect(parsed.messages[0]).toMatchObject({type:'location',text:'geo:30,31'});
    expect(()=>parseWebhook(payload({latitude:91,longitude:31}))).toThrow();expect(()=>parseWebhook(payload(undefined))).toThrow();
  });
});

describe('semantic routing preserves raw nearest-branch locations',()=>{
  it('lets the classifier read a typed city first, then passes it to the area resolver unchanged',async()=>{
    const f=classifiedFixture('Find the nearest BTC branch to Obour city.');
    const result=await f.strategy.reply({...base,text:'Obour city',requestKey:'semantic-city',history:cityHistory});
    expect(f.classifyIntent).toHaveBeenCalledOnce();expect(f.locations.area).toHaveBeenCalledOnce();expect(f.locations.area).toHaveBeenCalledWith('Obour city',expect.any(Array));
    expect(result.text).toContain('straight-line');expect(f.complete).not.toHaveBeenCalled();
  });
  it('passes native WhatsApp coordinates to the pin resolver unchanged',async()=>{
    const f=classifiedFixture('Find the nearest BTC branch using the shared location.');
    const result=await f.strategy.reply({...base,type:'location',text:'geo:30.09,31.32',requestKey:'semantic-native-pin',history:cityHistory});
    expect(f.locations.pin).toHaveBeenCalledWith('geo:30.09,31.32');expect(result.text).toContain('IRAM Korba — Heliopolis — less than 1 km');
    expect(f.locations.area).not.toHaveBeenCalled();expect(f.complete).not.toHaveBeenCalled();
  });
  it('passes a Google Maps short link to the pin resolver unchanged',async()=>{
    const link='https://maps.app.goo.gl/nHMGU2QsnEAnvA9W8?g_st=iw';
    const locations:LocationResolver={pin:vi.fn(async text=>text===link?{latitude:30.09,longitude:31.32}:coordinates(text)),area:vi.fn()};
    const f=classifiedFixture('Find the nearest BTC branch using the provided Google Maps pin.',locations);
    const result=await f.strategy.reply({...base,text:link,requestKey:'semantic-maps-link',history:cityHistory});
    expect(locations.pin).toHaveBeenCalledWith(link);expect(result.text).toContain('IRAM Korba — Heliopolis — less than 1 km');
    expect(locations.area).not.toHaveBeenCalled();expect(f.complete).not.toHaveBeenCalled();
  });
  it('uses grounded semantic extraction for natural wording and spelling correction',async()=>{
    const text='Could you check the closest BTC branch if I happen to be over by elobour city today?';
    const f=classifiedFixture('Find the nearest BTC branch to Obour City.',undefined,'elobour city','Obour City');
    const result=await f.strategy.reply({...base,text,requestKey:'semantic-natural-origin',history:[]});
    expect(f.locations.area).toHaveBeenCalledWith('Obour City',expect.any(Array));
    expect(result.text).toContain('straight-line');expect(f.complete).not.toHaveBeenCalled();
  });
  it('rejects a classifier location that is not evidenced by the customer message',async()=>{
    const f=classifiedFixture('Find the nearest BTC branch.',undefined,'Obour City','Obour City');
    const result=await f.strategy.reply({...base,text:'Which BTC branch is closest to me?',requestKey:'semantic-ungrounded-origin',history:[]});
    expect(result.reason).toBe('nearest_branch_location');expect(result.text).toContain('Which city or area');
    expect(f.locations.area).not.toHaveBeenCalled();expect(f.complete).not.toHaveBeenCalled();
  });
  it('rejects a semantically unrelated corrected place and safely falls back to the evidenced text',async()=>{
    const text='Find the nearest BTC branch if I am at Cairo.';
    const f=classifiedFixture('Find the nearest BTC branch to Obour City.',undefined,'Cairo','Obour City');
    const result=await f.strategy.reply({...base,text,requestKey:'semantic-wrong-correction',history:[]});
    expect(f.locations.area).toHaveBeenCalledWith('Cairo',expect.any(Array));
    expect(f.locations.area).not.toHaveBeenCalledWith('Obour City',expect.any(Array));
    expect(result.reason).toBe('approved_knowledge');expect(f.complete).not.toHaveBeenCalled();
  });
});

describe('nearest-branch requests keep their place across clarifications',()=>{
  const fresh=()=>{
    const area=vi.fn(async(text:string)=>({label:text,latitude:30.1914,longitude:31.450548}));
    const locations:LocationResolver={pin:vi.fn(async text=>coordinates(text)),area};
    const complete=vi.fn(),reserve=vi.fn();
    return {area,complete,reserve,strategy:new GroundedStrategy(async()=>[faq,...branches],{reserve,finish:vi.fn()},{complete},'whatsapp',locations)};
  };
  it.each([
    ['طب ايه اقرب فرع لمدينة العبور ؟','مجوهرات','مدينة العبور'],
    ['عايز اعرف اقرب فرع لطنطا','عايز مجوهرات بس','طنطا'],
    ['ايه اقرب فرع للساحل الشمالي؟','المجوهرات','الساحل الشمالي'],
    ['Which is the nearest branch to Zamalek?','Jewelry please','Zamalek'],
    ['closest store to Shubra please','jewelry','Shubra'],
    ['ايه اقرب فرع ليا لو انا في المنصورة؟','مجوهرات','المنصورة'],
  ])('does not ask for the place again after the product answer: %s',async(original,answer,place)=>{
    const f=fresh(),question=await f.strategy.reply({...base,text:original,requestKey:'q:'+original,history:[]});
    expect(question.reason).toBe('branch_product_clarification');
    const result=await f.strategy.reply({...base,text:answer,requestKey:'a:'+original,history:[{role:'user',content:original},{role:'assistant',content:question.text}]});
    expect(f.area).toHaveBeenCalledWith(place,expect.any(Array));
    expect(result.reason).toBe('approved_knowledge');expect(result.text).not.toMatch(/فروع المجوهرات عندنا|all our jewelry branches|في أي مدينة|Which city/);
    expect(f.complete).not.toHaveBeenCalled();
  });
  it.each([
    ['ar','مجوهرات','مدينة العبور'],['ar','BTC','طنطا'],['en','jewelry','Maadi'],['en','BTC','Zamalek'],
  ])('recognises its own location question (%s, %s) and uses the typed answer',async(language,product,place)=>{
    const f=fresh(),original=language==='ar'?`عايز اعرف اقرب فرع ${product}`:`What is the nearest ${product} branch?`;
    const ask=await f.strategy.reply({...base,text:original,requestKey:'ask:'+place,history:[]});
    expect(ask.reason).toBe('nearest_branch_location');
    const history:MessageContext['history']=[{role:'user',content:original},{role:'assistant',content:ask.text}];
    expect(continuesNearestBranch({...base,text:place,history})).toBe(true);
    const result=await f.strategy.reply({...base,text:place,requestKey:'place:'+place,history});
    expect(f.area).toHaveBeenCalledWith(place,expect.any(Array));expect(result.reason).toBe('approved_knowledge');expect(f.complete).not.toHaveBeenCalled();
  });
  it('recognises every location clarification it can send, in both languages',async()=>{
    const unresolved:LocationResolver={pin:vi.fn(async text=>coordinates(text)),area:vi.fn(async()=>null)};
    for(const language of ['ar','en'] as const)for(const product of ['jewelry','btc'] as const)for(const text of [language==='ar'?'اقرب فرع':'nearest branch',language==='ar'?'اقرب فرع لمكان مش معروف':'nearest branch to Nowhereville']){
      const ask=await nearestBranchReply({...base,language,text,history:[]},[faq,...branches],unresolved,product);
      expect(ask?.reason).toBe('nearest_branch_location');
      expect(continuesNearestBranch({...base,language,text:language==='ar'?'مدينة نصر':'Nasr City',history:[{role:'user',content:text},{role:'assistant',content:ask!.text}]})).toBe(true);
    }
  });
  it('walks back through a product question and a location question to the original request',async()=>{
    const f=fresh(),original='ايه اقرب فرع ليا؟';
    const productAsk=await f.strategy.reply({...base,text:original,requestKey:'chain:1',history:[]});
    expect(productAsk.reason).toBe('branch_product_clarification');
    const history:MessageContext['history']=[{role:'user',content:original},{role:'assistant',content:productAsk.text}];
    const placeAsk=await f.strategy.reply({...base,text:'مجوهرات',requestKey:'chain:2',history});
    expect(placeAsk.reason).toBe('nearest_branch_location');
    history.push({role:'user',content:'مجوهرات'},{role:'assistant',content:placeAsk.text});
    const result=await f.strategy.reply({...base,text:'مدينة العبور',requestKey:'chain:3',history});
    expect(result.reason).toBe('approved_knowledge');expect(result.text).toMatch(/^أقرب فرع للمجوهرات/);
    expect(f.area).toHaveBeenCalledWith('مدينة العبور',expect.any(Array));expect(f.complete).not.toHaveBeenCalled();
  });
  it.each([
    ['اقرب فرع مجوهرات لمدينة العبور ؟','مدينة العبور'],
    ['nearest jewelry branch to Dokki?','Dokki'],
    ['عايز مجوهرات من اقرب فرع لو انا في المعادي','المعادي'],
  ])('a full request naming a product is never mistaken for a bare product choice: %s',async(text,place)=>{
    const f=fresh();
    for(const menu of ['وصلتني رسالتك. يمكنني مساعدتك في المجوهرات، منتجات BTC، الفروع، الصيانة. اكتب الخدمة التي تريدها.',
      'علشان أحدد لك الفروع المناسبة، هل تبحث عن المجوهرات أم منتجات BTC؟']){
      const result=await f.strategy.reply({...base,text,requestKey:'full:'+text+menu.length,history:[{role:'user',content:'hello'},{role:'assistant',content:menu}]});
      expect(result.reason).toBe('approved_knowledge');expect(result.text).toMatch(/أقرب فرع|nearest jewelry branch/);
      expect(result.text).not.toMatch(/فروع المجوهرات عندنا|all our jewelry branches/);
    }
    expect(f.area).toHaveBeenCalledWith(place,expect.any(Array));
  });
  it('tells bare product choices apart from requests that also name a product',()=>{
    for(const text of ['مجوهرات','المجوهرات','Jewelry please','عايز سبائك بس','No diamonds','BTC','I want bullion','فروع المجوهرات'])expect(bareProductChoice(text)).not.toBeNull();
    for(const text of ['مجوهرات في المعادي','اقرب فرع مجوهرات','jewelry near Maadi','how much is BTC today','سعر السبائك','عايز اصلح مجوهرات'])expect(bareProductChoice(text)).toBeNull();
  });
});

describe('regions and places the map service cannot resolve',()=>{
  const regional=(evidence:string,query:string,latitude:number|null,longitude:number|null)=>{
    const area=vi.fn(async()=>null);
    const locations:LocationResolver={pin:vi.fn(async text=>coordinates(text)),area};
    const classifyIntent=vi.fn(async()=>({decision:{...classifiedNearest(`nearest branch to ${query}`,evidence,query),product:'jewelry' as const,originLatitude:latitude,originLongitude:longitude},input:180,output:35}));
    const complete=vi.fn(),reserve=vi.fn(async()=>({status:'new' as const,id:'intent'})),finish=vi.fn();
    return {area,complete,classifyIntent,strategy:new GroundedStrategy(async()=>branches,{reserve,finish},{complete,classifyIntent},'whatsapp',locations)};
  };
  it.each([
    ['ايه اقرب فرع للساحل الشمالي ؟','الساحل الشمالي','الساحل الشمالي',30.95,28.9],
    ['What is the nearest jewelry branch to the North Coast?','North Coast','North Coast',30.95,28.9],
    ['اقرب فرع مجوهرات للعين السخنة','العين السخنة','Ain Sokhna',29.6,32.31],
    ['اقرب فرع لمحافظة الشرقية','محافظة الشرقية','Sharqia Governorate',30.73,31.72],
  ])('uses the grounded approximate centre when the map has no single place: %s',async(text,evidence,query,latitude,longitude)=>{
    const f=regional(evidence,query,latitude,longitude),result=await f.strategy.reply({...base,text,requestKey:'region:'+text,history:[]});
    // The classifier's grounded estimate comes first, so the public geocoder is not asked.
    expect(f.area).not.toHaveBeenCalled();expect(result.reason).toBe('approved_knowledge');
    expect(result.text).toMatch(/من مركز المنطقة تقريبًا|from the approximate area centre/);expect(result.text).not.toContain('OpenStreetMap');
    expect(f.complete).not.toHaveBeenCalled();
  });
  it('ignores coordinates far from every branch, missing coordinates, or a place the customer never typed',async()=>{
    for(const [text,evidence,latitude,longitude] of [
      ['ايه اقرب فرع للساحل الشمالي ؟','الساحل الشمالي',48.85,2.35],
      ['ايه اقرب فرع للساحل الشمالي ؟','الساحل الشمالي',null,null],
      ['ايه اقرب فرع ليا ؟','الساحل الشمالي',30.95,28.9],
    ] as const){
      const f=regional(evidence,evidence,latitude,longitude),result=await f.strategy.reply({...base,text,requestKey:`reject:${text}:${latitude}`,history:[]});
      expect(result.reason).toBe('nearest_branch_location');expect(f.complete).not.toHaveBeenCalled();
    }
  });
  it('defers an unresolved answer to the semantic pass before asking for a pin again',async()=>{
    const f=regional('الساحل','الساحل الشمالي',30.95,28.9);
    const history:MessageContext['history']=[{role:'user',content:'اقرب فرع مجوهرات'},{role:'assistant',content:'في أي مدينة أو منطقة تتواجد؟ يمكنك أيضًا إرسال موقعك عبر واتساب أو رابط دبوس Google Maps لتحديد أقرب فرع للمجوهرات.'}];
    const result=await f.strategy.reply({...base,text:'الساحل',requestKey:'defer:coast',history});
    expect(f.classifyIntent).toHaveBeenCalledOnce();expect(result.reason).toBe('approved_knowledge');expect(result.text).toContain('تقريبًا');
  });
});

describe('area geocoder accepts wider named places',()=>{
  const feature=(name:string,type:string,lat=30.5,lon=31.5)=>({type:'Feature',geometry:{type:'Point',coordinates:[lon,lat]},properties:{name,type}});
  it.each([
    ['الشرقية','الشرقية','state'],
    ['عبور','العبور','city'],
    ['El Rehab','Al Rehab','suburb'],
    ['الدقهلية','الدقهلية','county'],
  ])('resolves %s against %s (%s)',async(query,name,type)=>{
    const fetcher=vi.fn().mockResolvedValue(Response.json({features:[feature(name,type)]}));
    expect(await new GeoLocations(fetcher).area(query,[{latitude:30,longitude:31}])).toMatchObject({latitude:30.5,longitude:31.5});
    const tags=fetcher.mock.calls[0][0].searchParams.getAll('osm_tag');
    expect(tags).toEqual(expect.arrayContaining(['place:city','place:state','place:region','place:neighbourhood']));
  });
  it('still rejects streets, businesses and look-alike names',async()=>{
    for(const features of [[feature('طريق الساحل الشمالي','street')],[feature('سى فيو الساحل الشمالي','locality')],[feature('IRAM Store','house')]]){
      const fetcher=vi.fn().mockResolvedValue(Response.json({features}));
      expect(await new GeoLocations(fetcher).area('الساحل الشمالي',[{latitude:30,longitude:31}])).toBeNull();
    }
  });
  it('treats a rate-limit page as no result instead of failing the reply',async()=>{
    const fetcher=vi.fn().mockResolvedValue(new Response('<html>Too many requests</html>',{status:200,headers:{'content-type':'text/html'}}));
    expect(await new GeoLocations(fetcher).area('Obour',[{latitude:30,longitude:31}])).toBeNull();
  });
});

describe('branches without an exact map location',()=>{
  const placed=(id:string,name:string,city:string,cityAr:string,mapsUrl:string,latitude='',longitude=''):KnowledgeSource=>({id,kind:'fact',label:id,updatedAt:'2026-12-10',
    content:JSON.stringify({category:'branch',value:{name,city,cityAr,latitude,longitude,address:`${id} Road`,hours:'10-10',mapsUrl}})});
  // Modern Google share links open a place page without coordinates.
  const placeOnly='https://www.google.com/maps/place/Branch/data=!4m2!3m1!1s0x14f5c5d52385eaf9:0x963e4a2ba9857ab4';
  const sources=[placed('korba','IRAM Korba','Heliopolis','مصر الجديدة','https://maps.google.com/?q=30.0893,31.3279'),
    placed('arkan','IRAM Arkan','6th of October City','6 أكتوبر','https://maps.google.com/?q=30.0213,31.0048'),
    placed('alex','IRAM Alex','Alexandria','الإسكندرية',placeOnly),placed('mansoura','IRAM Mansoura','Mansoura','المنصورة',placeOnly),
    placed('stars','TJH City Stars','Nasr City','مدينة نصر',placeOnly,'30.0731','31.3456')];
  const resolver=()=>({pin:vi.fn(async(text:string)=>coordinates(text)),area:vi.fn(async()=>null)}) satisfies LocationResolver;
  const ask=(text:string,locations:LocationResolver,hint:{evidence:string;query:string;latitude:number;longitude:number}|null=null)=>
    nearestBranchReply({type:'text',text,tenantId:'t',conversationId:'c',history:[]},sources,locations,'jewelry',hint,{classified:true});
  it.each([
    ['What is the nearest branch to Alexandria?','IRAM Alex','For Alexandria, this is the registered jewelry branch:'],
    ['nearest branch to Mansoura','IRAM Mansoura','For Mansoura, this is the registered jewelry branch:'],
    ['اقرب فرع للمنصورة','IRAM Mansoura','فرع المجوهرات المسجل فيها هو:'],
  ])('answers with the one branch in the customer’s own city instead of ranking far branches: %s',async(text,branch,intro)=>{
    const result=await ask(text,resolver());
    expect(result?.text).toContain(intro);expect(result?.text).toContain(branch);
    expect(result?.text).not.toMatch(/IRAM Arkan|IRAM Korba|km|كم/);
  });
  it('ranks by distance when the branch in that city has saved coordinates',async()=>{
    const result=await ask('nearest branch to Nasr City',resolver());
    expect(result?.text).toMatch(/^The nearest jewelry branch/);expect(result?.text).toContain('1. TJH City Stars');
  });
  it('places a customer by the classifier’s grounded estimate before asking the public geocoder',async()=>{
    const locations={pin:vi.fn(async(text:string)=>coordinates(text)),area:vi.fn(async(text:string)=>/tagamo|cairo/i.test(text)?{label:'Wrong place',latitude:22,longitude:31}:null)};
    const result=await ask('nearest branch to Tagamo3',locations,{evidence:'Tagamo3',query:'New Cairo',latitude:30.03,longitude:31.47});
    // Only the unpinned branches' own cities may be looked up, never the customer's place.
    expect(locations.area.mock.calls.map(call=>call[0])).toEqual(['Alexandria','Mansoura']);expect(result?.text).toContain('from the approximate area centre');
    expect(result?.text).toContain('1. TJH City Stars');
  });
  it('uses the public geocoder only when the classifier gave no estimate',async()=>{
    const locations={pin:vi.fn(async(text:string)=>coordinates(text)),area:vi.fn(async()=>({label:'Zamalek',latitude:30.06,longitude:31.22}))};
    const result=await ask('nearest branch to Zamalek',locations);
    expect(locations.area).toHaveBeenCalledWith('Zamalek',expect.any(Array));expect(result?.text).toContain('OpenStreetMap');
  });
});
