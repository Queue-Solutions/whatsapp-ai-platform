import type {AgentDecision,KnowledgeSource} from './contracts';
import type {MessageContext} from '../messaging/types';
import {branchData,currentBranch,displayedBranchSelection,explicitProduct,numberedBranchLines,orderedBranchSources,productIntent,sourceRef} from './branch-dialogue';
import {branchName,branchTitle,plainNames} from './branch-names';
import {matchingBranches,normalizeIntent} from './branch-scope';
import {btcBranchRecords,btcCatalog} from './btc-branches';
import {sourceUrls} from './approved-links';
import {customerLanguage} from './language';

/**
 * Prices and stock are confirmed by a sales advisor at a branch, not by the
 * assistant. A price or "do you have this item?" question gets one reply that
 * explains this, points to the online shop, and asks which branch is closest
 * (a numbered list). Picking a branch opens a personal follow-up whose ticket
 * names the customer's question and that branch, so the right branch calls.
 */
export type SalesTopic='price'|'availability';
/** The policy reply reason the database accepts for these replies (no ticket is opened yet). */
export const SALES_PROMPT_REASON='live_price_information';
// Every prompt contains this phrase, so a later branch pick can be recognised.
const ADVISOR={ar:'مسؤول المبيعات',en:'sales advisor'};

type Product='btc'|'jewelry'|null;
function productFor(context:MessageContext):Product {
  // Only the recent turns: an old BTC question must not turn today's price question into a BTC one.
  return explicitProduct(context.text??'')??productIntent({...context,history:(context.history??[]).slice(-8)});
}
/** Branches offering the product: BTC-enabled branches for BTC, every branch otherwise. */
function salesBranches(sources:KnowledgeSource[],product:Product){
  const branches=orderedBranchSources(sources.filter(source=>branchData(source)));
  if(product!=='btc')return branches;
  const catalog=btcCatalog(sources);
  const ids=new Set(catalog?.entries.flatMap(entry=>btcBranchRecords(entry,sources)).map(source=>source.id)??[]);
  return branches.filter(source=>ids.has(source.id));
}
/** The official website from the approved sources, and whether ordering online is approved. */
function onlineShop(sources:KnowledgeSource[]){
  for(const source of sources){
    const url=sourceUrls(source).find(value=>{
      try{return !/(?:^|\.)(?:instagram\.com|facebook\.com|google\.com|goo\.gl|wa\.me|whatsapp\.com)$/.test(new URL(value).hostname.toLowerCase());}catch{return false;}
    });
    if(!url||!/(?:website|online|web ?site|موقع|اون ?لاين)/.test(normalizeIntent(source.content)))continue;
    const ordering=sources.some(item=>/(?:shipping|delivery|deliver|order online|online order|شحن|توصيل|اطلب اون ?لاين|الطلب من خلال الموقع)/.test(normalizeIntent(item.content)));
    return {url,ordering,source};
  }
  return null;
}
const lineName=(source:KnowledgeSource,ar:boolean)=>branchTitle(branchData(source),ar);

/** The reply to a price or availability question: why a branch confirms it, the website, and which branch is closest. */
export function salesPrompt(context:MessageContext,sources:KnowledgeSource[],topic:SalesTopic,options:{explain?:boolean;branches?:KnowledgeSource[]}={}):AgentDecision {
  const ar=customerLanguage(context)==='ar',product=productFor(context);
  const narrowed=options.branches;
  const branches=narrowed??salesBranches(sources,product);
  const shop=product==='btc'?null:onlineShop(sources);
  const parts:string[]=[];
  if(narrowed)parts.push(ar?'دي فروعنا في المنطقة دي:':'Here are our branches in that area:');
  else{
    const why=options.explain
      ?ar?'لأن الأسعار بتتغير يوميًا مع سعر الذهب، فالمساعد الذكي ما يقدرش يأكد سعر حالي بدقة.':'Because prices change daily with the gold rate, the AI assistant cannot confirm a reliably current price.'
      :'';
    const lead=topic==='price'
      ?ar?`${product==='btc'?'أسعار منتجات BTC':'أسعار الذهب والمجوهرات'} بتتغير يوميًا مع سعر الذهب، علشان كده ${ADVISOR.ar} في أقرب فرع ليك هيأكد لك السعر الحالي ويتواصل معاك.`
        :`${product==='btc'?'BTC prices':'Gold and jewelry prices'} change daily with the gold rate, so a ${ADVISOR.en} at your nearest branch will confirm the current price and contact you.`
      :product==='btc'
        ?ar?`${ADVISOR.ar} في أقرب فرع ليك لمنتجات BTC هيأكد لك التوافر ويتواصل معاك.`:`A ${ADVISOR.en} at your nearest BTC branch will confirm availability and contact you.`
        :ar?`${ADVISOR.ar} في أقرب فرع ليك هيأكد لك التوافر والتصميمات المتاحة ويتواصل معاك.`
          :`A ${ADVISOR.en} at your nearest branch will confirm availability and the designs in stock, and contact you.`;
    parts.push(why?`${why} ${lead}`:lead);
    if(shop)parts.push(`${shop.ordering
      ?ar?'وتقدر كمان تتصفح تشكيلاتنا وتطلب أونلاين مع خدمة الشحن من موقعنا:':'You can also browse our collections and order online with delivery on our website:'
      :ar?'وتقدر كمان تتصفح تشكيلاتنا من موقعنا:':'You can also browse our collections on our website:'}\n${shop.url}`);
  }
  if(branches.length>1)parts.push(`${narrowed
    // No advisor phrase here: the original prompt before this list keeps the pick pending.
    ?ar?'اكتب رقم الفرع الأقرب ليك:':'Reply with the number of the closest branch:'
    :ar?'إيه أقرب فرع ليك؟ اكتب رقم الفرع أو اسمه:':'Which branch is closest to you? Reply with the branch number or name:'}\n\n${numberedBranchLines(branches.map(source=>lineName(source,ar))).join('\n')}`);
  else if(branches.length===1)parts.push(ar?`أقرب فرع متاح ليك هو ${lineName(branches[0],ar)}. اكتب اسمه لو حابب ${ADVISOR.ar} هناك يتواصل معاك.`
    :`The branch available for this is ${lineName(branches[0],ar)}. Reply with its name if you’d like its ${ADVISOR.en} to contact you.`);
  else parts.push(ar?'إيه أقرب فرع أو منطقة ليك؟':'Which branch or area is closest to you?');
  return {action:'answer',reason:SALES_PROMPT_REASON,text:parts.join('\n\n'),
    sources:[...(shop?[sourceRef(shop.source)]:[]),...branches.map(sourceRef)]};
}

/** Whether the conversation is waiting for the customer to pick a branch for a sales enquiry. */
function pendingSales(context:MessageContext){
  const history=context.history??[];
  const assistant=history.map((message,index)=>({message,index})).filter(item=>item.message.role==='assistant');
  const latest=assistant.at(-1),previous=assistant.at(-2);
  // Also recognise the earlier wording, for chats prompted before it changed.
  const isPrompt=(text:string)=>{const t=normalizeIntent(plainNames(text));return [ADVISOR.ar,'مستشار المبيعات',ADVISOR.en].some(phrase=>t.includes(phrase));};
  const isList=(text:string)=>plainNames(text).split('\n').filter(line=>/^\s*\d{1,2}[.)]\s+\S/.test(line)).length>1;
  // The prompt itself, or a narrower list shown right after it.
  const prompt=latest&&isPrompt(latest.message.content)?latest:latest&&previous&&isList(latest.message.content)&&isPrompt(previous.message.content)?previous:null;
  if(!prompt)return null;
  const content=normalizeIntent(plainNames(prompt.message.content));
  const topic:SalesTopic=/السعر|سعر|\bprices?\b/.test(content)?'price':'availability';
  // The customer's own question: the messages they sent just before the prompt.
  const asked:string[]=[];
  for(let index=prompt.index-1;index>=0&&history[index].role==='user'&&asked.length<2;index--)asked.unshift(history[index].content.trim());
  return {topic,product:/\bbtc\b/.test(content)&&!/المجوهرات|jewelry/.test(content)?'btc' as const:null,question:asked.join(' ').replace(/\s+/g,' ').trim()};
}

/** A ticket for the chosen branch. The follow-up then collects the name and phone. */
function salesLead(context:MessageContext,topic:SalesTopic,question:string,branch:KnowledgeSource):AgentDecision {
  const ar=customerLanguage(context)==='ar',value=branchData(branch)!;
  // Staff read the summary in the dashboard and the business's list. Branch names stay as saved.
  const asked=question.length>160?`${question.slice(0,157)}…`:question;
  const label=topic==='price'?(ar?'طلب سعر':'Price request'):(ar?'استفسار عن منتج':'Product enquiry');
  const summary=`${label}${asked?`: «${asked}»`:''}. ${ar?'الفرع المطلوب':'Branch'}: ${branchTitle(value,ar)}`;
  const name=branchName(value,ar);
  return {action:'handoff',reason:'human_requested',sources:[],text:'',attentionSummary:summary,
    followUpIntro:ar?`تمام، ${ADVISOR.ar} في ${name} هيتواصل معاك ${topic==='price'?'ويأكد لك السعر':'ويأكد لك التوافر'}.`
      :`Great, a ${ADVISOR.en} at ${name} will contact you to confirm the ${topic==='price'?'price':'availability'}.`};
}

/**
 * A price or product question. When it already names one branch the ticket is
 * opened at once; otherwise the customer is asked which branch is closest.
 */
export function salesEnquiryReply(context:MessageContext,sources:KnowledgeSource[],topic:SalesTopic,options:{explain?:boolean}={}):AgentDecision {
  const named=orderedBranchSources(matchingBranches(context.text??'',salesBranches(sources,productFor(context))));
  if(named.length===1&&!options.explain)return salesLead(context,topic,(context.text??'').trim(),named[0]);
  // "Price also?" right after one branch's details is about that branch.
  const discussed=named.length||options.explain?null:currentBranch(context,sources);
  if(discussed&&salesBranches(sources,productFor(context)).some(source=>source.id===discussed.id))return salesLead(context,topic,(context.text??'').trim(),discussed);
  return salesPrompt(context,sources,topic,options);
}

/** The customer's branch pick after a sales prompt: a number from the list or a short branch name. */
export function salesSelectionReply(context:MessageContext,sources:KnowledgeSource[]):AgentDecision|null {
  const pending=pendingSales(context);if(!pending)return null;
  const text=(context.text??'').trim();
  const displayed=displayedBranchSelection(context,sources);
  if(displayed)return displayed.records.length===1?salesLead(context,pending.topic,pending.question,displayed.records[0]):null;
  // A new question is answered normally; a short reply naming a place is a pick.
  if(!text||/[?؟]/.test(text)||text.split(/\s+/).length>6)return null;
  const candidates=salesBranches(sources,pending.product);
  const named=orderedBranchSources(matchingBranches(text,candidates.length?candidates:sources));
  if(named.length===1)return salesLead(context,pending.topic,pending.question,named[0]);
  if(named.length>1)return salesPrompt(context,sources,pending.topic,{branches:named});
  return null;
}

/**
 * The branch a new ticket is about: a number the customer picked from a list,
 * or the one branch named in their latest message or the last few turns. It is
 * added to the ticket summary (shown to staff and copied to the business's
 * list) unless the summary already names it, so the right branch follows up.
 */
export function withTicketBranch(context:MessageContext,decision:AgentDecision,sources:KnowledgeSource[]):AgentDecision {
  const summary=decision.attentionSummary?.trim()??'';
  if(!sources.length)return decision;
  const picked=displayedBranchSelection(context,sources);
  let branch=picked?.records.length===1?picked.records[0]:null;
  if(!branch){
    for(const text of [context.text??'',...(context.history??[]).slice(-4).reverse().map(message=>message.content)]){
      const matches=orderedBranchSources(matchingBranches(text,sources));
      if(matches.length===1){branch=matches[0];break;}
      if(matches.length>1)break;
    }
  }
  const value=branch?branchData(branch):null;
  if(!value)return decision;
  const known=normalizeIntent(plainNames(summary));
  if([value.name,value.nameAr].some(name=>name?.trim()&&known.includes(normalizeIntent(name.trim()))))return decision;
  const ar=customerLanguage(context)==='ar';
  const line=`${ar?'الفرع':'Branch'}: ${branchTitle(value,ar)}`;
  return {...decision,attentionSummary:summary?`${summary}\n${line}`:line};
}
