import type {AgentDecision,KnowledgeSource} from './contracts';
import {branchName,branchSeparator,branchTitle} from './branch-names';
import type {MessageContext} from '../messaging/types';
import {branchData,currentBranch,productIntent,productQuestion,sourceRef,orderedBranchSources,numberedBranchLines} from './branch-dialogue';
import {btcCatalog,btcBranchRecords} from './btc-branches';
import {nearestIntent,normalizeIntent,locationWords,branchMatches,matchingBranches} from './branch-scope';
import {distanceKm,point,coordinates,type LocationResolver} from './branch-location';
import {customerLanguage,replyLanguage} from './language';
import {bareProductChoice,productPrompt} from './conversation-context';
import {knowledgeGap} from './knowledge-gap';
import {continuesRepairService,repairBranchCatalog,repairBranchRecords} from './repair-faq';

// Must recognise every location question this module asks (see the clarify
// texts below) in both languages; a test asserts that it does.
const areaPrompt=/which city or area|tell me your current city or area|share (?:your |a )?(?:whatsapp location|google maps pin)|couldn.t identify (?:that|the) area|انت في انهي مدينه|في [اأ]ي مدين[ةه]|ابعت.*(?:لوكيشن|موقعك)|[اإ]رسال موقعك|لم [اأ]تمكن من تحديد (?:هذه|هذة|تلك)?\s*(?:المنطقه|المنطقة|الموقع)/i;
export interface SemanticOrigin {evidence:string;query:string;latitude?:number|null;longitude?:number|null}
function areaAnswer(text:string){return text.length<=120&&!/\?|؟|\b(?:price|cost|buy|refund|hours|job|thanks|yes|no|what|how)\b|سعر|بكام|اشتري|استرجاع|مواعيد|وظيفه|شكرا/.test(normalizeIntent(text));}
function cleanArea(value:string){
  let result=value.trim();
  // Remove conversational corrections without weakening the geocoder's exact
  // place-name validation. The remaining value still has to resolve to one
  // unambiguous city/area before any distance is calculated.
  result=result.replace(/^(?:no|nope)\b[\s,!:;-]*/i,'')
    .replace(/^(?:told\s+(?:u|you)|i\s+(?:already\s+)?(?:said|told\s+you)|as\s+i\s+said|it(?:'s|\s+is)|the\s+(?:city|area)\s+is|my\s+(?:city|area)\s+is)\b[\s,!:;-]*/i,'')
    .replace(/^(?:لا|لأ)\b[\s،,:!؛-]*/,'')
    .replace(/^(?:ما\s+انا\s+)?(?:قلتلك|قولتلك|قلت\s+لك|قولت\s+لك|زي\s+ما\s+قلتلك|انا\s+قلتلك)[\s،,:!؛-]*/,'')
    .replace(/\s+(?:right\s+now|currently|today|now|دلوقتي|دلوقت|حاليا|حالياً|الان|الآن)$/i,'')
    .replace(/^[\s"'“”‘’([{]+|[\s"'“”‘’\])}.،,!?؟:;؛-]+$/g,'').trim();
  return /^(?:me|here|مني|هنا)$/i.test(result)?'':result;
}
/** "nearest branch to X" / "اقرب فرع (مجوهرات) لمدينة X" / "للساحل": the place after the proximity phrase. */
function proximityTarget(text:string){
  const english=text.match(/\b(?:nearest|closest)\b(?:\s+[\w'-]+){0,4}?\s+to\s+(?!me\b|you\b|us\b|my\s+location\b)(.+?)(?=\s+(?:what|which|where|please|and\s+i|so\s+i)\b|[?؟!,.]|$)/i);
  if(english)return english[1];
  const arabic=text.match(/(?:اقرب|أقرب)(?:\s+[^\s?؟!]+){0,3}?\s+ل(ل?)([^\s?؟!]+)([^?؟!]*?)(?=\s+(?:ايه|فين|ازاي|ازاى|عايز|عاوز|محتاج|ممكن)(?:\s|$)|[?؟!،,.]|$)/);
  if(!arabic)return '';
  // ل + ال is written لل: restore the article ("للساحل" -> "الساحل").
  const first=arabic[1]?`ال${arabic[2]}`:arabic[2];
  // "ليا/لينا/لو" are pronouns or particles and "للمجوهرات/لخدمة" name the product, not a place.
  if((!arabic[1]&&arabic[2].length<3)||/^(?:يا|ينا|يك|يكي|كم|كو|هم|ها|سه)$/.test(arabic[2])||/^(?:ال)?(?:خدم[ةه]|مجوهرات|سبائك|سبايك|صيان[ةه]|منتجات|فرع|فروع)$/.test(first))return '';
  return `${first}${arabic[3]}`;
}
const arabicStop=/^(?:ايه|إيه|فين|ازاي|ازاى|اقرب|أقرب|عايز|عاوز|محتاج|ممكن|فرع|فروع|الفرع|فضلك|حضرتك|لو|و)$/;
/**
 * The place after an Arabic location preposition ("لو انا في X", "قريب من X").
 * Every preposition is tried and the last one naming a place wins, so a
 * leading "من اقرب فرع" never hides the place that follows it.
 */
function arabicPlace(text:string){
  const found:string[]=[];
  for(const match of text.matchAll(/(?:^|\s)(?:(?:انا|اني)\s+)?(?:في|من|عند|قريب\s+من|جنب)\s+/g)){
    const words:string[]=[];
    for(const word of text.slice((match.index??0)+match[0].length).split(/\s+/)){
      const clean=word.replace(/[?؟!،,.]+$/,'');
      if(!clean||arabicStop.test(clean)||words.length>=6)break;
      words.push(clean);if(clean!==word)break;
    }
    if(words.length)found.push(words.join(' '));
  }
  return found.at(-1)??'';
}
function inlineArea(text:string){
  const near=proximityTarget(text);if(cleanArea(near))return cleanArea(near);
  const english=text.match(/\b(?:(?:i(?:'m|\s+am)\s+)?(?:located\s+)?(?:in|from|at|near|around)|close\s+to)\s+(.+?)(?=\s+(?:what|which|where|who|how|would|could|can|should|and\s+i|so\s+i)\b|[?؟!]|$)/i);
  const arabic=arabicPlace(text);
  const arabicDestination=text.match(/(?:^|\s)لل\s*(.+?)(?=\s+(?:ايه|فين|ازاي|ازاى|اقرب|أقرب|عايز|عاوز|محتاج|ممكن)\b|[?؟!]|$)/i);
  return cleanArea(english?.[1]??(arabic||arabicDestination?.[1]||''));
}
function areaReply(text:string){
  return inlineArea(text)||cleanArea(text);
}
function normalizedEvidence(value:string){
  return value.normalize('NFKC').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
/** Evidence comparison that ignores attached Arabic prefixes: "للساحل" contains "الساحل". */
function looseEvidence(value:string){
  return normalizedEvidence(value).split(' ').map(word=>word.length>3?word.replace(/^(?:[وفبك])?(?:ال|لل|ل)/,''):word).join(' ');
}
const quotes=(messages:string[],evidence:string)=>{const key=looseEvidence(evidence);return !!key&&messages.some(message=>looseEvidence(message).includes(key));};
function editDistanceWithin(value:string,target:string,limit:number){
  if(value===target)return true;
  if(Math.abs(value.length-target.length)>limit)return false;
  let previous=Array.from({length:target.length+1},(_,index)=>index);
  for(let row=1;row<=value.length;row++){
    const current=[row];let minimum=row;
    for(let column=1;column<=target.length;column++){
      current[column]=Math.min(current[column-1]+1,previous[column]+1,previous[column-1]+(value[row-1]===target[column-1]?0:1));
      minimum=Math.min(minimum,current[column]);
    }
    if(minimum>limit)return false;
    previous=current;
  }
  return previous[target.length]<=limit;
}
/** Accept a classifier origin only when its evidence is visibly in one of the customer's own messages. */
function groundedSemanticOrigin(messages:string[],hint?:SemanticOrigin|null){
  if(!hint?.evidence.trim()||!hint.query.trim()||hint.evidence.length>160||hint.query.length>120)return '';
  const evidenceKey=normalizedEvidence(hint.evidence),queryKey=normalizedEvidence(hint.query);
  if(!evidenceKey||!queryKey||!quotes(messages,hint.evidence)||!/\p{L}/u.test(queryKey))return '';
  if(/https?:|geo:|@|[-+]?\d+\.\d+\s*,/i.test(hint.query))return '';
  const comparable=(value:string)=>value.replace(/\b(?:city|town|district|of|the|al|el)\b|مدينه|مدينة|منطقة|المنطقه|المنطقة/g,'').replace(/\s+/g,'');
  const evidence=comparable(evidenceKey),query=comparable(queryKey),limit=Math.max(2,Math.floor(Math.max(evidence.length,query.length)*.25));
  return evidence&&query&&editDistanceWithin(evidence,query,limit)?hint.query.trim():'';
}
function approvedAreaOrigin(query:string,mapped:Array<{source:KnowledgeSource;position:{latitude:number;longitude:number}}>){
  const noise=new Set(['city','town','district','area','new','the','in','at','مدينه','المدينه','منطقه','المنطقه','الجديده']);
  const wanted=[...new Set(locationWords(query).filter(word=>word.length>2&&!noise.has(word)))];
  if(!wanted.length)return null;
  const matches=mapped.filter(entry=>{
    const data=branchData(entry.source);
    if(!data)return false;
    const words=new Set(locationWords(`${data.name} ${data.city??''} ${data.address??''}`));
    return wanted.every(word=>words.has(word));
  });
  if(!matches.length)return null;
  return {label:query,latitude:matches.reduce((sum,entry)=>sum+entry.position.latitude,0)/matches.length,
    longitude:matches.reduce((sum,entry)=>sum+entry.position.longitude,0)/matches.length};
}
/** The classifier's place is quoted from the customer's own words and is the place being resolved. */
function evidencedPlace(messages:string[],hint:SemanticOrigin|null|undefined,query:string){
  const evidence=looseEvidence(hint?.evidence??''),place=looseEvidence(query);
  if(!evidence||!place||!quotes(messages,hint?.evidence??''))return false;
  return place===looseEvidence(hint?.query??'')||place.includes(evidence)||evidence.includes(place);
}
/** The classifier's approximate centre, accepted only inside the branches' own region (±3°). */
function semanticCentre(hint:SemanticOrigin|null|undefined,branches:Array<{latitude:number;longitude:number}>,label:string){
  const position=point(hint?.latitude,hint?.longitude);
  if(!position||!branches.length||(position.latitude===0&&position.longitude===0))return null;
  const lats=branches.map(p=>p.latitude),lons=branches.map(p=>p.longitude);
  const inside=position.latitude>=Math.min(...lats)-3&&position.latitude<=Math.max(...lats)+3&&position.longitude>=Math.min(...lons)-3&&position.longitude<=Math.max(...lons)+3;
  return inside?{...position,label}:null;
}
/**
 * The customer's earlier turns that the current message continues, walking
 * back through our own clarifying questions (product choice, location) to the
 * original nearest-branch request. Most recent first; empty when the current
 * message does not answer such a question.
 */
export function pendingNearestTurns(history:NonNullable<MessageContext['history']>):string[]{
  const turns:string[]=[];
  for(let index=history.length-1;index>=1&&turns.length<3;index-=2){
    const assistant=history[index],user=history[index-1];
    if(assistant.role!=='assistant'||user.role!=='user'||!(areaPrompt.test(assistant.content)||productPrompt(assistant.content)))break;
    turns.push(user.content);
    if(user.content.startsWith('geo:')||nearestIntent({tenantId:'',conversationId:'',type:'text',text:user.content,history:history.slice(0,index-1)}))return turns;
  }
  return [];
}
function continuation(context:MessageContext){
  const text=context.text??'',history=context.history??[];
  const lastAssistant=[...history].reverse().find(m=>m.role==='assistant')?.content??'';
  const pending=pendingNearestTurns(history);
  const answeringArea=areaPrompt.test(lastAssistant)&&(areaAnswer(text)||!!coordinates(text)||/^https:\/\//.test(text));
  const answeringProduct=pending.length>0&&productPrompt(lastAssistant)&&!!bareProductChoice(text);
  return {pending,answeringArea,answeringProduct};
}
/** True only when the current message answers a nearest-branch question already asked by the assistant. */
export function continuesNearestBranch(context:MessageContext){
  const {answeringArea,answeringProduct}=continuation(context);
  return answeringArea||answeringProduct||(continuesRepairService(context)&&nearestIntent(context));
}
/** The location the customer shared most recently in this conversation. */
function lastSharedLocation(context:MessageContext){
  return [...(context.history??[])].reverse().find(message=>message.role==='user'&&message.content.startsWith('geo:'))?.content??'';
}
/** "I already sent you my location" */
function alreadySharedLocation(text:string){
  const t=normalizeIntent(text);
  return /لوكيشن|موقعي|الموقع|مكاني|\b(?:location|pin)\b/.test(t)&&/باعت|بعت|ارسلت|شيرت|\b(?:sent|shared|send it|gave)\b/.test(t);
}
const distanceQuestion=/يبعد|بتبعد|بعيد(?:ه)?\s+(?:عن|عني|علي)|المسافه|\bhow far\b|\bdistance\b|\bfar from\b/;
/** "How far is the City Stars branch from me?": the distance to that one branch. */
export async function branchDistanceReply(context:MessageContext,sources:KnowledgeSource[],locations:LocationResolver,originHint?:SemanticOrigin|null,options:{deferUnresolved?:boolean}={}):Promise<AgentDecision|null>{
  const text=context.text??'',history=context.history??[],current=context.type==='location'||!!coordinates(text);
  // A location sent in answer to our own question continues the earlier distance question.
  const lastAssistant=history.at(-1)?.role==='assistant'?history.at(-1)!.content:'';
  const question=current||alreadySharedLocation(text)?areaPrompt.test(lastAssistant)?history.at(-2)?.content??'':'':text;
  // "A branch not far from me" asks for the nearest one instead.
  if(!distanceQuestion.test(normalizeIntent(question))||/(?:مش|غير)\s+بعيد|\bnot (?:too )?far\b/.test(normalizeIntent(question)))return null;
  const named=matchingBranches(question,sources),branch=named.length===1?named[0]:named.length?null:currentBranch(context,sources);
  const value=branch&&branchData(branch);if(!value)return null;
  const target=point(value.latitude,value.longitude)??await locations.pin(value.mapsUrl??'');if(!target)return null;
  const ar=customerLanguage(context)==='ar',name=branchName(value,ar);
  const typed=current?'':groundedSemanticOrigin([text],originHint);
  // A typed place that is the branch's own area is the branch, not where the customer is.
  const place=typed&&!matchingBranches(typed,[branch]).length?semanticCentre(originHint,[target],typed):null;
  const shared=current?coordinates(text):place?null:coordinates(lastSharedLocation(context));
  const origin=shared??place;
  if(!origin)return options.deferUnresolved?null:{action:'clarify',reason:'nearest_branch_location',sources:[],text:ar
    ?`علشان أحسب لك المسافة إلى ${name}، ابعت موقعك عبر واتساب أو رابط دبوس Google Maps.`
    :`To work out how far ${name} is, please share your WhatsApp location or a Google Maps pin.`};
  const km=distanceKm(origin,target),distance=km<1?(ar?'أقل من 1 كم':'less than 1 km'):`${ar?'حوالي':'about'} ${km.toFixed(1)} ${ar?'كم':'km'}`;
  const from=place?(ar?`عن ${place.label}`:`from ${place.label}`):ar?'عن موقعك':'from your location';
  return {action:'answer',reason:'approved_knowledge',sources:[sourceRef(branch)],text:[
    ar?`${name} يبعد ${distance} ${from}، بخط مستقيم وليس مسافة الطريق.`:`${name} is ${distance} ${from}, in a straight line rather than by road.`,
    value.mapsUrl?.trim()?`${ar?'رابط الموقع':'Location link'}:\n${value.mapsUrl.trim()}`:'',
  ].filter(Boolean).join('\n\n')};
}
export interface NearestOptions {
  /** The semantic classifier identified a nearest-branch request. */
  classified?:boolean;
  /** Return null instead of asking for a location, so a later semantic pass can try first. */
  deferUnresolved?:boolean;
}
/** Intercept proximity requests before keyword branch matching or model generation. */
export async function nearestBranchReply(context:MessageContext,sources:KnowledgeSource[],locations:LocationResolver,productHint?:'btc'|'jewelry'|null,originHint?:SemanticOrigin|null,options:NearestOptions={}):Promise<AgentDecision|null>{
  const text=context.text??'',history=context.history??[];
  const {pending,answeringArea,answeringProduct}=continuation(context);
  if(!nearestIntent(context)&&context.type!=='location'&&!answeringArea&&!answeringProduct&&!options.classified)return null;
  const repairContext=continuesRepairService(context);
  const product=productHint??(answeringProduct?bareProductChoice(text):null)??(repairContext?'jewelry':productIntent(context));if(!product)return productQuestion(context);
  const languageText=(context.type==='location'||!!coordinates(text))?[...history].reverse().find(m=>m.role==='user'&&!m.content.startsWith('geo:'))?.content??'':text;
  const ar=(context.language??replyLanguage(languageText))==='ar';
  const clarify=(value:string):AgentDecision|null=>options.deferUnresolved?null:({action:'clarify',reason:'nearest_branch_location',text:value,sources:[]});
  const native=context.type==='location'||!!coordinates(text)||/^https:\/\//.test(text);
  // The origin, most specific first: a pin or link now, a classifier origin
  // grounded in the customer's own words, the area typed now, then the place
  // named in the original request this message continues.
  const resent=!native&&alreadySharedLocation(text)?lastSharedLocation(context):'';
  const semantic=native||resent?'':groundedSemanticOrigin([text,...pending],originHint);
  let query=native?text:resent||semantic||(answeringArea?areaReply(text):inlineArea(text));
  for(const turn of pending){
    if(query)break;
    query=turn.startsWith('geo:')?turn:inlineArea(turn);
  }
  if(!query){
    const known=history.slice(-4).filter(m=>m.role==='user').reverse().find(m=>/^(?:i(?:'m| am)|انا)\s+(?:in|from|في|من)\s+/i.test(m.content));
    // Otherwise the location shared earlier in this conversation still applies.
    query=(known?inlineArea(known.content):'')||lastSharedLocation(context);
  }
  if(!query)return clarify(ar
    ?`في أي مدينة أو منطقة تتواجد؟ يمكنك أيضًا إرسال موقعك عبر واتساب أو رابط دبوس Google Maps لتحديد أقرب فرع ${product==='btc'?'لخدمة BTC':'للمجوهرات'}.`
    :`Which city or area are you in? Or share your WhatsApp location or a Google Maps pin so I can find a nearby ${product==='btc'?'BTC':'jewelry'} branch.`);
  query=query.replace(/^(?:i(?:'m| am)|انا)\s+(?:in|from|في|من)\s+/i,'').trim();
  const btc=product==='btc'?btcCatalog(sources):null;
  if(product==='btc'&&(!btc||!btc.entries.length))return knowledgeGap(context,'No complete per-branch BTC settings confirm an eligible branch list.');
  const repair=product==='jewelry'&&repairContext?repairBranchCatalog(sources):null;
  if(product==='jewelry'&&repairContext&&(!repair||!repair.entries.length))return knowledgeGap(context,'No complete per-branch maintenance settings confirm an eligible branch list.');
  const repairMatches=repair?.entries.map(entry=>({entry,matches:repairBranchRecords(entry,sources)}))??[];
  if(repairMatches.some(match=>match.matches.length!==1))return knowledgeGap(context,'Every approved maintenance branch must match exactly one saved branch record before comparing distances.');
  const expected=btc?btc.entries.length:repair?repair.entries.length:sources.filter(s=>branchData(s)).length;
  const candidateRows=btc?btc.entries.flatMap(e=>{const matches=btcBranchRecords(e,sources);return matches.length===1?[{source:matches[0],name:e.name}]:[];})
    :repair?repairMatches.map(({entry,matches})=>({source:matches[0],name:branchData(matches[0])?.name??entry.name}))
      :sources.filter(s=>branchData(s)).map(source=>({source,name:branchData(source)!.name}));
  const candidates=orderedBranchSources(candidateRows.map(row=>row.source)).map(source=>candidateRows.find(row=>row.source.id===source.id)!);
  if(!expected)return knowledgeGap(context,'No approved branch records are available for a location comparison.');
  // A named area that already contains eligible branches is more useful than a
  // global top-three distance list. Return every eligible branch registered in
  // that area, including equivalent names such as Tagamo3, Fifth Settlement and
  // New Cairo, before falling back to geographic ranking.
  const found=context.type==='location'||coordinates(query)||/^https:\/\//.test(query)
    ?{sources:[],tier:null}:branchMatches(query,candidates.map(candidate=>candidate.source));
  const areaList=(areaMatches:KnowledgeSource[]):AgentDecision=>{
    const one=areaMatches.length===1;
    const matchedIds=new Set(areaMatches.map(source=>source.id));
    const inArea=candidates.filter(candidate=>matchedIds.has(candidate.source.id));
    const serviceSources=[...(btc?.sources??[]),...(repair?.sources??[])];
    const intro=product==='btc'
      ?ar?(one?`بالنسبة لمنطقة ${query}، فرع منتجات BTC المسجل فيها هو:`:`بالنسبة لمنطقة ${query}، فروع منتجات BTC المسجلة فيها هي:`)
        :one?`For ${query}, this is the registered BTC branch:`:`For ${query}, these are the registered BTC branches:`
      :repair
        ?ar?(one?`بالنسبة لمنطقة ${query}، فرع الصيانة والعناية الفنية المسجل فيها هو:`:`بالنسبة لمنطقة ${query}، فروع الصيانة والعناية الفنية المسجلة فيها هي:`)
          :one?`For ${query}, this is the registered maintenance branch:`:`For ${query}, these are the registered maintenance branches:`
        :ar?(one?`بالنسبة لمنطقة ${query}، فرع المجوهرات المسجل فيها هو:`:`بالنسبة لمنطقة ${query}، فروع المجوهرات المسجلة فيها هي:`)
          :one?`For ${query}, this is the registered jewelry branch:`:`For ${query}, these are the registered jewelry branches:`;
    const lines=numberedBranchLines(inArea.map(candidate=>branchTitle({...branchData(candidate.source),name:candidate.name},ar,candidate.name)));
    const footer=ar?'اكتب رقم الفرع أو اسمه لعرض العنوان الكامل ورابط الموقع'+(product==='btc'?' ورقم خدمة BTC.':'.')
      :'Type a branch number or name to receive its full address and location link'+(product==='btc'?' and BTC phone number.':'.');
    return {action:'answer',reason:'approved_knowledge',sources:[...new Map([...serviceSources,...inArea.map(candidate=>candidate.source)].map(source=>[source.id,source])).values()].map(sourceRef),
      text:[intro,lines.join('\n'),footer].join('\n\n')};
  };
  if(found.sources.length>1)return areaList(found.sources);
  // One branch whose own name or city is the area is the answer even when its
  // map location is missing or only estimated, rather than ranking it behind
  // (or dropping it for) exactly located branches in other cities.
  const ownArea=found.sources.length===1&&(found.tier==='name'||found.tier==='city')?found.sources[0]:null;
  // Bound outbound map lookups; missing/unmatched records remain part of the coverage check.
  const located=await Promise.all(candidates.slice(0,32).map(async entry=>{
    const data=branchData(entry.source)!;
    const position=point(data.latitude,data.longitude)??await locations.pin(data.mapsUrl??'');
    return position?{...entry,position}:null;
  }));
  const mapped=located.filter((v):v is NonNullable<typeof v>=>v!==null);
  // Some saved Maps links are place pages without coordinates. Locate those
  // branches approximately by their saved city so a branch in the customer's
  // own city is not omitted: prefer confirmed pins of other branches in the
  // same saved city, and only otherwise ask the bounded area geocoder.
  const approximate=new Set<string>();
  if(mapped.length){
    const anchors=mapped.map(entry=>entry.position);
    const cityKey=(source:KnowledgeSource)=>normalizeIntent(branchData(source)?.city??'').trim();
    const fallback=await Promise.all(candidates.slice(0,32).filter((_,index)=>!located[index]).map(async entry=>{
      const city=branchData(entry.source)?.city?.trim();if(!city)return null;
      const siblings=mapped.filter(item=>cityKey(item.source)===cityKey(entry.source));
      if(siblings.length)return {...entry,position:{latitude:siblings.reduce((sum,item)=>sum+item.position.latitude,0)/siblings.length,
        longitude:siblings.reduce((sum,item)=>sum+item.position.longitude,0)/siblings.length}};
      const area=await locations.area(city,anchors);
      return area?{...entry,position:{latitude:area.latitude,longitude:area.longitude}}:null;
    }));
    for(const entry of fallback)if(entry){mapped.push(entry);approximate.add(entry.source.id);}
  }
  if(ownArea&&(approximate.has(ownArea.id)||!mapped.some(entry=>entry.source.id===ownArea.id)))return areaList([ownArea]);
  const serviceSources=[...(btc?.sources??[]),...(repair?.sources??[])];
  if(!mapped.length)return {action:'answer',reason:'approved_knowledge',sources:[...serviceSources,...candidates.slice(0,32).map(c=>c.source)].map(sourceRef),text:ar
    ?'إحداثيات الفروع الدقيقة غير متاحة للمقارنة حاليًا، لذلك لا يمكنني تحديد الفرع الأقرب بدقة. اكتب اسم الفرع المطلوب لعرض عنوانه ورابط الموقع المتاح.'
    :'Confirmed branch coordinates are not available for an accurate comparison right now. Type a branch name and I can send its saved address and available location link.'};
  const pin=await locations.pin(query);
  const approvedArea=pin?null:approvedAreaOrigin(query,mapped);
  // The classifier's approximate centre of a place quoted from the customer's
  // own words comes before the public geocoder: it understands Egyptian
  // spellings, Franco-Arabic and regions such as a coast, while OpenStreetMap
  // often lacks or duplicates those places. It is used only when it lies near
  // the business's own branches, and the reply calls distances approximate.
  const semanticArea=pin||approvedArea||native||!evidencedPlace([text,...pending],originHint,query)?null:semanticCentre(originHint,mapped.map(m=>m.position),query);
  // Before the classifier has run (deferUnresolved), leave typed places to it.
  const externalArea=pin||approvedArea||semanticArea||options.deferUnresolved?null:await locations.area(query,mapped.map(m=>m.position));
  const area=approvedArea??semanticArea??externalArea;
  const origin=pin??area;
  if(!origin)return clarify(ar?'لم أتمكن من تحديد المنطقة بشكل مؤكد. أرسل موقعك عبر واتساب أو رابط دبوس Google Maps لأقارن المسافات بدقة.'
    :'I couldn’t identify the area unambiguously. Please share your WhatsApp location or a Google Maps pin so I can compare distances.');
  const ranked=mapped.map(m=>({...m,distance:distanceKm(origin,m.position)})).sort((a,b)=>a.distance-b.distance||a.name.localeCompare(b.name));
  // Closest first: the list order is the answer to "which is nearest?".
  const nearest=ranked[0],shown=ranked.slice(0,3),complete=mapped.length===expected;
  const serviceName=repair?(ar?'للصيانة':'maintenance'):product==='btc'?(ar?'لمنتجات BTC':'BTC'):ar?'للمجوهرات':'jewelry';
  const km=(value:number)=>value<1?(ar?'أقل من 1 كم':'less than 1 km'):`${value.toFixed(1)} ${ar?'كم':'km'}`;
  const intro=ar?`أقرب فرع ${serviceName} ${area?'لمنطقتك':'لموقعك'} هو ${branchName({...branchData(nearest.source),name:nearest.name},ar,nearest.name)}، على بعد ${approximate.has(nearest.source.id)||area?'حوالي ':''}${km(nearest.distance)}.\n\nدي أقرب الفروع${area?' من مركز المنطقة تقريبًا':''}:`
    :`The nearest ${serviceName} branch to ${area?'your area':'you'} is ${branchName({...branchData(nearest.source),name:nearest.name},ar,nearest.name)}, ${approximate.has(nearest.source.id)||area?'about ':''}${km(nearest.distance)} away.\n\nHere are the closest options${area?' from the approximate area centre':''}:`;
  const caveat=ar?`المسافات بخط مستقيم وليست مسافة الطريق${approximate.size?'، والمسافات المعلّمة (تقريبي) تقديرية لعدم توفر موقع دقيق للفرع':''}.`
    :`Distances are straight-line, not driving distances${approximate.size?'. Those marked (approx.) are estimates because the branch has no exact pin':''}.`;
  const coverage=complete?'':ar?'بعض الفروع غير مشمولة في المقارنة لعدم توفر موقعها، وقد يكون أحدها أقرب.'
    :'Some branches without location data are not included, and one of them could be closer.';
  const lines=numberedBranchLines(shown.map(m=>`${branchTitle({...branchData(m.source),name:m.name},ar,m.name)}${branchSeparator(ar)}${km(m.distance)}${approximate.has(m.source.id)?(ar?' (تقريبي)':' (approx.)'):''}`));
  return {action:'answer',reason:'approved_knowledge',sources:[...new Map([...serviceSources,...candidates.slice(0,32).map(c=>c.source)].map(s=>[s.id,s])).values()].map(sourceRef),text:[intro,lines.join('\n'),caveat,coverage,
    ar?'اكتب رقم الفرع أو اسمه لعرض العنوان الكامل ورابط الموقع'+(product==='btc'?' ورقم خدمة BTC.':'.')
      :'Type a branch number or name to receive its full address and location link'+(product==='btc'?' and BTC phone number.':'.'),
    externalArea?(ar?'بيانات المنطقة: © OpenStreetMap contributors':'Area data: © OpenStreetMap contributors'):'',
  ].filter(Boolean).join('\n\n')};
}
