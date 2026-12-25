import type {KnowledgeSource,AgentDecision} from './contracts';
import type {MessageContext} from '../messaging/types';
import {branchScope,branchMatches,normalizeIntent,matchingBranches,locationWords,locationWordClose} from './branch-scope';
import {arabicSchedule,customerLanguage} from './language';
import {branchArea,branchName,branchTitle,plainNames} from './branch-names';

/**
 * IRAM's two product lines. BTC is only gold bars (سبائك) and gold coins (جنيه
 * ذهب، نص جنيه، ربع جنيه). Every other piece is jewelry: engagement sets,
 * wedding bands, rings, chains, bracelets, earrings, tennis pieces, necklaces,
 * pendants, charms and so on. Patterns run on normalizeIntent text.
 */
export const bullionPattern=/\bbtc\b|\bbullion\b|\bingots?\b|\bgold (?:bars?|pounds?)\b|\bcoins?\b(?!\s+(?:necklaces?|pendants?|rings?|bracelets?|charms?|earrings?))|سبائك|سبيكه|(?:نص|نصف|ربع)\s*(?:ال)?جنيه|جنيهات? (?:ال)?(?:ذهب|دهب)|جنيه (?:ال)?(?:ذهب|دهب)/;
const jewelryPattern=new RegExp([
  String.raw`\bjewel(?:ry|lery|s)?\b|\b(?:rings?(?! (?:me|back|us))|wedding bands?|engagement|solitaires?|necklaces?|chains?|bracelets?|bangles?|earrings?|studs|hoops|pendants?|charms?|anklets?|brooch(?:es)?|tennis|diamonds?)\b`,
  // Arabic words, with an optional article or conjunction in front.
  String.raw`(?<![\p{L}])(?:و|ب|ف)?(?:ال|لل)?(?:مجوهرات|مشغولات|الماس|ماس|شبكه|شبكات|دبله|دبل|خاتم|خواتم|محبس|سلسله|سلاسل|انسيال|انسيالات|حلق|حلقان|اقراط|قرط|تونز|تونزات|تنس|كوليه|كوليهات|كليه|كليهات|اسوره|اساور|غويشه|غوايش|تعليقه|تعليقات|تعاليق|دلايه|دلايات|شارم|شارمز|خلخال|بروش|سوليتير)(?:ات|ين|ي|ه|ها|ك|تي|تك)?(?![\p{L}])`,
].join('|'),'u');
// "BTC not jewelry", "مش عايزه BTC عايزه ألماس": the rejected product is not the request.
const negatedEnglish=/\b(?:not|don['’]?t (?:want|need)|do not (?:want|need)|instead of|rather than|other than|without|except)\s+(?:the |any |your )?(?:btc|bullion|ingots?|gold (?:bars?|coins?)|coins?|jewel(?:ry|lery)|diamonds?|rings?|necklaces?|bracelets?|earrings?|chains?)\b/g;
const negatedArabic=new RegExp(String.raw`(?<![\p{L}])(?:مش|مو|غير|بدل|بلاش|بدون|ما ?عدا)\s+(?:(?:عايز|عاوز|محتاج|بدور|بسال|قصدي|اقصد)(?:ه|ين)?\s+(?:علي\s+|عن\s+)?)?(?:ال)?(?:btc|سبائك|سبيكه|جنيهات?(?:\s+(?:ال)?(?:ذهب|دهب))?|مجوهرات|مشغولات|الماس|ماس|شبكه|شبكات|دبل|دبله|خاتم|خواتم|سلسله|سلاسل|حلق|حلقان|انسيال|كوليه)(?![\p{L}])`,'gu');
/** The normalized text without the products the customer says they do not want. */
export function withoutNegatedProducts(text:string){
  return normalizeIntent(text).replace(negatedEnglish,' ').replace(negatedArabic,' ');
}
// Longer product words, compared with a small spelling tolerance ("سيبكه", "jewelery").
const productSpellings={btc:['سبائك','السبائك','سبيكه','السبيكه','bullion'],
  jewelry:['مجوهرات','المجوهرات','jewelry','jewellery','diamond','diamonds','necklace','bracelet','earrings']};
function productsNamed(text:string){
  const t=withoutNegatedProducts(text),btc=bullionPattern.test(t),jewelry=jewelryPattern.test(t);
  if(btc||jewelry)return {btc,jewelry};
  const words=(t.match(/[\p{L}]{5,}/gu)??[]);
  const close=(targets:string[])=>words.some(word=>targets.some(target=>locationWordClose(word,target)));
  return {btc:close(productSpellings.btc),jewelry:close(productSpellings.jewelry)};
}
/** The product the customer's own words name, or null when they name none or both. */
export function explicitProduct(text:string):'btc'|'jewelry'|null {
  const {btc,jewelry}=productsNamed(text);
  return btc===jewelry?null:btc?'btc':'jewelry';
}
/** Whether the text mentions this product at all. */
export function mentionsProduct(text:string,product:'btc'|'jewelry'){
  return (product==='btc'?bullionPattern:jewelryPattern).test(withoutNegatedProducts(text));
}
export function productIntent(context:MessageContext):'btc'|'jewelry'|null {
  for(const text of [context.text??'',...(context.history??[]).filter(m=>m.role==='user').map(m=>m.content).reverse()]){
    const {btc,jewelry}=productsNamed(text);
    if(btc&&jewelry)return null;
    if(btc)return 'btc';if(jewelry)return 'jewelry';
    // Only a rejected product is named: an older turn must not bring it back.
    const t=normalizeIntent(text);
    if(bullionPattern.test(t)||jewelryPattern.test(t))return null;
  }
  // These exact headings are emitted only after product routing has already been resolved.
  for(const message of [...(context.history??[])].reverse().filter(m=>m.role==='assistant')){
    const assistant=normalizeIntent(message.content);
    if(/فروع المجوهرات|\bjewelry branches\b/.test(assistant))return 'jewelry';
    if(/(?:الفروع المتاحه لمنتجات btc|فروع منتجات btc|خدمه منتجات btc متاحه في الفروع|\bbranches offering btc products\b|\bbtc branches\b|\bbranches with btc service\b|الفروع المتاحه لخدمه btc|فروع خدمه btc|خدمه btc والسبائك متاحه في الفروع|\bbtc \/ bullion (?:service )?branches\b|\bbranches offering btc \/ bullion\b|\bbranches\b.{0,40}\bbtc \/ bullion service\b|\bbtc \/ bullion service\b.{0,40}\bbranches\b)/.test(assistant))return 'btc';
  }
  return null;
}
/** Maintenance in the customer's words, including the workshop ("الورشة"). Runs on normalizeIntent text. */
export const maintenancePattern=/\b(?:maintenance|repairs?|technical care|workshops?)\b|صيانه|تصليح|اصلاح|(?<![\p{L}])(?:و|ب|ف)?(?:ال|لل)?ورش(?:ه|تكم|كم)?(?![\p{L}])/u;
/** Which service a numbered directory listed, from its own heading. */
export function directoryService(content:string):'btc'|'maintenance'|'jewelry' {
  const text=normalizeIntent(content);
  if(maintenancePattern.test(text))return 'maintenance';
  if(bullionPattern.test(text))return 'btc';
  return 'jewelry';
}
/** The service the customer mentioned most recently (latest message first). */
export function latestServiceContext(context:MessageContext):'btc'|'maintenance'|'jewelry'|null {
  for(const text of [context.text??'',...(context.history??[]).filter(m=>m.role==='user').map(m=>m.content).reverse()]){
    const t=normalizeIntent(text);
    if(maintenancePattern.test(t))return 'maintenance';
    const {btc,jewelry}=productsNamed(text);
    if(btc&&!jewelry)return 'btc';if(jewelry&&!btc)return 'jewelry';
  }
  return null;
}
export function branchData(source:KnowledgeSource):Record<string,string>|null {
  try{const d=JSON.parse(source.content);return source.kind==='fact'&&d.category==='branch'?d.value:null;}catch{return null;}
}
export const sourceRef=(s:KnowledgeSource)=>({id:s.id,kind:s.kind,updatedAt:s.updatedAt});
/** Match the stable order shown in the branch menu, preserving input order for legacy/test sources. */
export function orderedBranchSources<T extends KnowledgeSource>(sources:T[]):T[]{
  return sources.map((source,index)=>({source,index})).sort((a,b)=>{
    const first=a.source.branchOrder,second=b.source.branchOrder;
    if(first!=null&&second!=null&&first!==second)return first-second;
    if(first!=null&&second==null)return -1;if(first==null&&second!=null)return 1;
    return a.index-b.index;
  }).map(item=>item.source);
}
export const numberedBranchLines=(lines:string[])=>lines.map((line,index)=>`${lines.length>1?`${index+1}.`:'•'} ${line}`);
const namesOnlyRequest=/\b(?:(?:just|only)\s+(?:the\s+)?(?:branch\s+)?names?|(?:without|omit|skip|no|don't|do not)\s+(?:the\s+)?(?:full\s+)?(?:addresses?|details?|maps?|links?))\b|(?:الاسماء|اسماء الفروع)\s*(?:بس|فقط)|(?:من غير|بدون|بلاش)\s*(?:العناوين|عناوين|تفاصيل|مواقع|لوكيشنات)/;
const contextualDetailRequest=/\b(?:locations?|addresses?|details?|maps?|links?)\b|(?:مواقعهم|عناوينهم|لوكيشن|لوكيشنات|موقع|مواقع|عناوين|تفاصيل)/;
export function wantsBranchDetails(text:string){
  const normalized=normalizeIntent(text);
  const standaloneCollective=/^(?:both|all|them|these|those|الاتنين|الاثنين|كلاهما|كلهم|هم)[.!،,؟? ]*$/.test(normalized);
  return !namesOnlyRequest.test(normalized)&&(contextualDetailRequest.test(normalized)||standaloneCollective);
}
export const selectionNumber=(text:string)=>{
  const normalized=text.replace(/[٠-٩۰-۹]/g,c=>String(c.charCodeAt(0)-(c<='٩'?1632:1776))).trim();
  const match=normalized.match(/^(?:branch\s*|فرع\s*)?(\d{1,2})[.)]?[.!،,؟? ]*$/i);
  return match?Number(match[1]):null;
};
export function branchReplyArabic(context:MessageContext){
  return customerLanguage(context)==='ar';
}
function numberedBranchChoices(content:string,sources:KnowledgeSource[]){
  return content.split(/\r?\n/).flatMap(line=>{
    const match=plainNames(line).trim().match(/^(\d{1,2})[.)]\s+(.+)$/);if(!match)return [];
    const records=matchingBranches(match[2],sources);
    return records.length===1?[{number:Number(match[1]),records}]:[];
  });
}
/** Resolve a numeric reply against the most recent actual branch directory. */
export function displayedBranchSelection(context:MessageContext,sources:KnowledgeSource[]){
  const selectedNumber=selectionNumber(context.text??'');
  if(selectedNumber==null)return null;
  for(const message of [...(context.history??[])].reverse().filter(item=>item.role==='assistant')){
    const choices=numberedBranchChoices(message.content,sources);
    if(choices.length<2)continue;
    return {number:selectedNumber,total:Math.max(...choices.map(choice=>choice.number)),records:orderedBranchSources(choices.find(choice=>choice.number===selectedNumber)?.records??[]),directory:message.content};
  }
  return null;
}
/**
 * Resolve the branch that currently owns the conversation. A directory names
 * several branches and is deliberately ignored; a customer's explicit branch,
 * a numeric directory selection, or the latest single-branch detail reply can
 * move the active branch forward.
 */
export function activeBranchRecord(context:MessageContext,sources:KnowledgeSource[]){
  const displayed=displayedBranchSelection(context,sources);
  if(displayed?.records.length===1)return displayed.records[0];
  const turns=[context.text??'',...(context.history??[]).slice(-10).reverse().map(message=>message.content)];
  for(const text of turns){
    const matches=orderedBranchSources(matchingBranches(text,sources));
    if(matches.length===1)return matches[0];
  }
  return null;
}
/**
 * The one branch the assistant's latest replies were about (its details, its
 * sales ticket). Replies naming no branch are skipped; a list of several
 * branches means no single branch is being discussed.
 */
export function currentBranch(context:MessageContext,sources:KnowledgeSource[]):KnowledgeSource|null {
  const replies=(context.history??[]).filter(message=>message.role==='assistant').slice(-2).reverse();
  for(const reply of replies){
    const text=normalizeIntent(plainNames(reply.content));
    const named=sources.filter(source=>{
      const value=branchData(source);
      return [value?.name,value?.nameAr].some(name=>!!name?.trim()&&text.includes(normalizeIntent(plainNames(name)).trim()));
    });
    if(named.length)return named.length===1?named[0]:null;
  }
  return null;
}
/** Resolve plural branch references from the most recent assistant directory. */
export function contextualBranchRecords(context:MessageContext,sources:KnowledgeSource[]){
  const displayed=displayedBranchSelection(context,sources);
  if(displayed)return displayed.records;
  if(!wantsBranchDetails(context.text??''))return [];
  // "Send me the location of the Arkan branch" names its branch: the list shown before does not widen it.
  const named=branchMatches(context.text??'',sources);
  if(named.tier==='name'||named.tier==='city')return orderedBranchSources(named.sources);
  for(const message of [...(context.history??[])].reverse().filter(item=>item.role==='assistant')){
    const words=new Set(locationWords(plainNames(message.content)));
    const records=sources.filter(source=>{
      const value=branchData(source);if(!value?.name)return false;
      // The directory may have shown the English or the saved Arabic name.
      return [value.name,value.nameAr].some(name=>{
        const identity=locationWords(name??'').filter(word=>!['iram','tjh','ارم','branch','store','mall','hotel','the','el','al','فرع','الفرع','فندق','مول'].includes(word));
        return identity.length>0&&identity.every(word=>words.has(word));
      });
    });
    if(records.length>1)return orderedBranchSources(records);
  }
  const active=activeBranchRecord(context,sources);
  return active?[active]:[];
}
export function productQuestion(context:MessageContext):AgentDecision {
  return {action:'clarify',reason:'branch_product_clarification',sources:[],text:customerLanguage(context)==='ar'
    ?'علشان أحدد لك الفروع المناسبة، هل تبحث عن المجوهرات أم منتجات BTC؟'
    :'To show you the right branches, are you looking for jewelry or BTC products?'};
}
export function isLocationRequest(context:MessageContext,sources:KnowledgeSource[]){
  let t=normalizeIntent(context.text??'');
  if(/^(?:btc|bullion|jewel(?:ry|lery)|سبائك|السبائك|مجوهرات|المجوهرات)[.!؟? ]*$/.test(t)){
    const previous=[...(context.history??[])].reverse().find(m=>m.role==='user');
    if(previous)t=normalizeIntent(previous.content);
  }
  if(/\b(?:hours|opening|closing|open|close|payment|pay|cards?|phone|price|sell|buy|offer|services?|delivery|refund|returns?|warranty|parking)\b|مواعيد|ساعات|دفع|سعر|تليفون|بتبيع|بيبيع|متاح|خدمات|استرجاع|استبدال|ركنه/.test(t))return false;
  // Mentioning a branch inside a product-availability question is not a
  // request for that branch's address. Keep the rule grammatical and
  // product-agnostic so it applies to any catalog item, not a fixed SKU list.
  const explicitLocation=/\b(?:where|address|location|directions?|maps?|branches|locations|stores|shops)\b|(?:فين|عنوان|العنوان|موقع|الموقع|لوكيشن|فروع|افرع|اماكن)/.test(t);
  const inventoryQuestion=/\b(?:(?:what|which).{0,45}(?:have|carry|stock|offer|sell)|(?:do|does).{0,35}(?:have|carry|stock|offer|sell)|(?:is|are).{0,35}(?:available|sold))\b|(?:ايه|ما هي|هل).{0,35}(?:عندكم|متوفر|موجود|بتبيع|بيبيع)/.test(t);
  if(inventoryQuestion&&!explicitLocation)return false;
  return branchScope(context,sources)!=='none';
}
export function needsProductQuestion(context:MessageContext,sources:KnowledgeSource[]){
  return sources.some(s=>branchData(s))&&branchScope(context,sources)!=='none'&&!productIntent(context);
}
const arabicNames=(value:Record<string,string>)=>({...(value.nameAr?.trim()?{nameAr:value.nameAr.trim()}:{}),...(value.cityAr?.trim()?{cityAr:value.cityAr.trim()}:{})});
/** Branch addresses and general hours must not leak into a directory or BTC service answer. */
export function branchSourceContent(context:MessageContext,source:KnowledgeSource,sources:KnowledgeSource[]){
  const value=branchData(source);if(!value)return source.content;
  if(branchScope(context,sources)==='directory'||(productIntent(context)==='btc'&&!isLocationRequest(context,sources))){
    return JSON.stringify({category:'branch',value:{name:value.name,city:value.city??'',...arabicNames(value)}});
  }
  if(productIntent(context)==='btc')return JSON.stringify({category:'branch',value:{name:value.name,city:value.city??'',...arabicNames(value),address:value.address,mapsUrl:value.mapsUrl}});
  return source.content;
}
/** Render confirmed record fields, never model-generated addresses or map links. */
export function renderBranchAnswer(context:MessageContext,decision:AgentDecision,sources:KnowledgeSource[]):AgentDecision {
  if(decision.action!=='answer')return decision;
  const scope=branchScope(context,sources),ar=branchReplyArabic(context);
  const records=orderedBranchSources(sources.filter(s=>branchData(s)&&decision.sources.some(ref=>ref.id===s.id&&ref.kind===s.kind)));
  if(scope==='directory'&&productIntent(context)==='jewelry'&&records.length===1&&sources.filter(source=>branchData(source)).length>1){
    // A one-branch "directory" is really an answer: give its location at once
    // instead of asking the customer to pick from a list of one.
    const d=branchData(records[0])!;
    if(d.address?.trim()){
      const place=branchArea(d,ar)||branchName(d,ar);
      return {...decision,text:`${ar?`أيوه، عندنا فرع في ${place}:`:`Yes — we have a branch in ${place}:`}\n\n${branchDetailText(d,ar,false)}`};
    }
  }
  if(scope==='directory'&&productIntent(context)==='jewelry'&&records.length){
    const lines=numberedBranchLines(records.map(s=>branchTitle(branchData(s),ar)));
    const allCount=sources.filter(source=>branchData(source)).length;
    const cities=[...new Set(records.map(source=>branchData(source)?.city?.trim()).filter(Boolean))];
    const area=cities.length===1?branchArea(branchData(records[0]),ar):'';
    const intro=records.length===allCount
      ?ar?'أكيد، دي كل فروع المجوهرات عندنا:':'Sure — here are all our jewelry branches:'
      :cities.length===1
        ?ar?`أكيد، دي فروع المجوهرات المتاحة في ${area}:`:`Sure — here are our jewelry branches in ${area}:`
        :ar?'أكيد، دي فروع المجوهرات المطابقة لطلبك:':'Sure — here are the jewelry branches matching your request:';
    return {...decision,text:`${intro}\n\n${lines.join('\n')}\n\n${ar?'اكتب رقم الفرع أو اسمه لعرض العنوان الكامل ورابط الموقع.':'Reply with a branch number or name for its full address and location link.'}`};
  }
  if(scope==='directory'&&productIntent(context)==='btc'){
    const footer=ar?'اكتب رقم الفرع أو اسمه لعرض العنوان الكامل ورابط الموقع.':'Type the branch number or name to receive its full address and location link.';
    const intro=ar?'دي الفروع المتاحة لمنتجات BTC:':'Here are the branches offering BTC products:';
    const body=decision.text.startsWith(intro)?decision.text:`${intro}\n\n${decision.text}`;
    return {...decision,text:body.endsWith(footer)?body:`${body}\n\n${footer}`};
  }
  if(scope==='detail'&&isLocationRequest(context,sources)&&records.length===1){
    const d=branchData(records[0])!;
    if(!d.address?.trim())return decision;
    return {...decision,text:branchDetailText(d,ar)};
  }
  return decision;
}

export function branchDetailText(value:Record<string,string>,ar:boolean,acknowledge=true){
  const name=branchName(value,ar),address=value.address.trim(),mapsUrl=value.mapsUrl?.trim();
  return `${acknowledge?(ar?`أكيد، دي تفاصيل موقع ${name}:\n\n`:`Sure — here are the location details for ${name}:\n\n`):''}${branchTitle(value,ar)}\n\n${address}\n\n${mapsUrl|| (ar?'رابط الموقع غير متاح لهذا الفرع حاليًا.':'A location link is not currently available for this branch.')}`;
}

function requestsBranchHours(text:string){
  return /\b(?:hours|opening|closing|open|close|times?)\b|(?:مواعيد|ساعات العمل|فاتحين|بيفتح|بتفتح|يقفل|بتقفل)/.test(normalizeIntent(text));
}
/**
 * The branch detail the customer's own words ask for. The classifier's rewrite
 * can drop it (for example "مواعيده ايه؟" labelled as a general branch
 * question), so these words decide what the reply answers.
 */
export function requestedDetail(text:string):'hours'|'phone'|'address'|null {
  const t=normalizeIntent(text);
  if(requestsBranchHours(text))return 'hours';
  if(/\b(?:phone|number|call|mobile|whatsapp)\b|رقم|تليفون|تلفون|موبايل|نمره|اتصل|اكلم/.test(t))return 'phone';
  if(/\b(?:address|location|directions?|maps?)\b|عنوان|لوكيشن|موقع|خريطه/.test(t))return 'address';
  return null;
}

/** Render the approved hours field verbatim so a selected branch never depends on model retrieval. */
function branchHoursText(value:Record<string,string>,ar:boolean){
  // Arabic chats get the approved schedule in Arabic (fixed word mapping; unchanged if it cannot be fully translated).
  const local=(text?:string)=>{const value=text?.trim()??'';return ar&&value?arabicSchedule(value):value;};
  const name=branchName(value,ar),hours=local(value.hours),exceptions=local(value.exceptions);
  return `${ar?`مواعيد عمل ${name}:`:`Opening hours for ${name}:`}\n\n${hours}${exceptions?`\n\n${ar?'مواعيد الإغلاق الأسبوعية أو العطلات:':'Weekly closures or holiday hours:'} ${exceptions}`:''}`;
}

/** Complete jewelry directories never depend on the model's knowledge-size selection. */
export function directJewelryDirectory(context:MessageContext,sources:KnowledgeSource[]):AgentDecision|null {
  if(branchScope(context,sources)!=='directory'||productIntent(context)!=='jewelry'||wantsBranchDetails(context.text??''))return null;
  const matched=matchingBranches(context.text??'',sources);
  const records=orderedBranchSources((matched.length?matched:sources).filter(source=>branchData(source)));
  if(!records.length)return null;
  return renderBranchAnswer(context,{action:'answer',reason:'approved_knowledge',text:'',sources:records.map(sourceRef)},sources);
}

/** Exact branch or area selections can be answered without waiting for a model or consuming its output budget. */
export function directBranchDetail(context:MessageContext,sources:KnowledgeSource[],anyProduct=false):AgentDecision|null {
  const scope=branchScope(context,sources);
  if(!anyProduct&&productIntent(context)!=='jewelry')return null;
  const hoursRequested=requestsBranchHours(context.text??'');
  const displayed=displayedBranchSelection(context,sources);
  if(displayed&&!displayed.records.length){
    const ar=branchReplyArabic(context);
    return {action:'clarify',reason:'branch_number_out_of_range',sources:[],text:ar
      ?`القائمة فيها ${displayed.total} فرع. اختر رقمًا من 1 إلى ${displayed.total}.`
      :`That list has ${displayed.total} branches. Please choose a number from 1 to ${displayed.total}.`};
  }
  const contextual=displayed?.records??contextualBranchRecords(context,sources);
  if(!contextual.length&&(!['detail','directory'].includes(scope)||(!hoursRequested&&!isLocationRequest(context,sources))))return null;
  let matches=orderedBranchSources(contextual.length?contextual:matchingBranches(context.text??'',sources));
  if(!matches.length&&/^(?:btc|bullion|jewel(?:ry|lery)|سبائك|السبائك|مجوهرات|المجوهرات)[.!؟? ]*$/i.test(normalizeIntent(context.text??''))) {
    const previous=[...(context.history??[])].reverse().find(m=>m.role==='user');
    if(previous)matches=matchingBranches(previous.content,sources);
  }
  if(!matches.length)return null;
  if(matches.length>1&&!wantsBranchDetails(context.text??''))return null;
  const values=matches.map(source=>branchData(source)!);
  const decision={action:'answer' as const,reason:'approved_knowledge',text:'',sources:matches.map(sourceRef)};
  if(hoursRequested){
    if(values.some(value=>!value.hours?.trim()))return null;
    const ar=branchReplyArabic(context),blocks=values.map(value=>branchHoursText(value,ar));
    return {...decision,text:blocks.length===1?blocks[0]:numberedBranchLines(blocks).join('\n\n')};
  }
  if(values.some(value=>!value.address?.trim()))return null;
  if(matches.length===1)return {...decision,text:branchDetailText(values[0],branchReplyArabic(context))};
  const ar=branchReplyArabic(context),blocks=numberedBranchLines(values.map(value=>branchDetailText(value,ar,false)));
  return {...decision,text:`${ar?'أكيد، دي تفاصيل مواقع الفروع اللي طلبتها:':'Sure — here are the requested branch locations:'}\n\n${blocks.join('\n\n')}`};
}
