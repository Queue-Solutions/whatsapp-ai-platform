import {branchDistanceReply,continuesNearestBranch,nearestBranchReply} from './nearest-branch';
import {plainNames,protectBranchNames} from './branch-names';
import {GeoLocations,type LocationResolver} from './branch-location';
import {btcBranchReply,btcCatalog,btcBranchRecords} from './btc-branches';
import {technicalFailure,recoverableFailure,RECOVERY_FALLBACK_REASON} from './recovery';
import {hasUnsupportedLink,offeredLinks} from './approved-links';
import {surveyThanks} from '../surveys/survey';
import {explicitProduct,needsProductQuestion,productQuestion,renderBranchAnswer,directBranchDetail,directJewelryDirectory,productIntent,bullionPattern,displayedBranchSelection,directoryService,latestServiceContext,selectionNumber,branchData,currentBranch,maintenancePattern} from './branch-dialogue';
import {resolveContinuation,isProductChoiceContinuation,isShortAcceptance} from './conversation-context';
import {unsolicitedBranches,scopeClarification,branchScope,normalizeIntent,matchingBranches} from './branch-scope';
import { detectAttention, summarizeAttention } from './attention-detection';
import {replyLanguage,customerLanguage,withCustomerLanguage,arabicSchedule} from './language';
import { socialReply } from './social-reply';
import type { MessageContext, ReplyStrategy } from '../messaging/types';
import type { AgentDecision, KnowledgeSource } from './contracts';
import type { UsageLedger } from './ledger';
import { AI_MODEL,modelCostNano } from './config';
import { selectKnowledge, selectReturnsKnowledge } from './knowledge-selection';
import { knowledgeGap } from './knowledge-gap';
import { activeFollowUpReply, beginFollowUp, continueFollowUp, isCareerEnquiry, repeatFollowUp } from './follow-up';
import {careerFaqReply} from './career-faq';
import {continuesRepairService,repairFaqReply,repairBranchCatalog,repairBranchRecords} from './repair-faq';
import {directPriceQuestion,asksWhyNoPrice} from './pricing';
import {salesEnquiryReply,salesSelectionReply,withTicketBranch} from './sales-enquiry';
import { formatReply, formatBusinessReply, formatBranchReply } from './reply-format';
import { buildRequest, ModelFailure, type ModelProvider } from './openai';
import {buildIntentRequest,catalogFingerprint,contextForIntent,isStoredIntentDecision,validatedContactName,type IntentDecision,type StoredIntentDecision} from './intent-classification';
import {branchOpenNowReply,pluralBranches,serviceOpenLead} from './branch-hours';
import {branchServicesReply} from './branch-services';
import {isProductDifferenceFollowUp} from './product-explanation';
import {sharedBranchDetailReply} from './shared-branch-detail';
export type SourceLoader = (tenant: string) => Promise<KnowledgeSource[]>;
export function fallback(context: MessageContext, reason: string, action: AgentDecision['action'] = 'unavailable'): AgentDecision {
  const ar = customerLanguage(context) === 'ar';
  if(technicalFailure(reason))return {text:'',action:'suppress',reason,sources:[]};
  const text = action === 'handoff'
    ? ar ? 'يتطلب طلبك متابعة شخصية من فريق IRAM. سيتم إيقاف الردود الآلية لهذه المحادثة حتى يتمكن الفريق من مراجعتها والرد عليك.' : 'Your request requires personal attention from the IRAM team. Automated replies will be paused while the team reviews the conversation and responds.'
    : reason === 'answer_not_supported'
      ? ar ? 'أنا هنا لمساعدتك في كل ما يخص IRAM: المجوهرات، ومنتجات BTC، والفروع، والصيانة، والاستبدال والاسترجاع.\n\nبماذا يمكنني مساعدتك؟' : 'I can help with anything related to IRAM: jewelry, BTC products, our branches, maintenance, and returns or exchanges.\n\nWhat would you like to know?'
      : ar ? 'لا تتوفر لديّ معلومة مؤكدة عن هذا الطلب حاليًا. ممكن توضح لي استفسارك أكثر، أو تتواصل مع فريق IRAM مباشرة؟' : 'I don’t have confirmed information about this request at the moment. Could you tell me a little more about what you need, or contact the IRAM team directly?';
  return { text, action, reason, sources: [] };
}
function sourcesCurrent(decision: AgentDecision, available: KnowledgeSource[]) {
  return decision.sources.every(s => available.some(a => a.id === s.id && a.kind === s.kind && a.updatedAt === s.updatedAt));
}
function isAgentDecision(value:unknown):value is AgentDecision {
  if(!value||typeof value!=='object')return false;
  const decision=value as Partial<AgentDecision>;
  return typeof decision.text==='string'&&typeof decision.action==='string'&&typeof decision.reason==='string'&&Array.isArray(decision.sources);
}
/** Media cannot be read yet: say so kindly and invite a typed question. */
/**
 * Meta delivers some messages as type `unsupported` with no content, notably a
 * brand-new contact's first message on a coexistence number. Nothing was
 * readable, so greet a first contact and ask what they need; later, ask for a resend.
 */
function unreadableReply(context:MessageContext):AgentDecision {
  const first=!(context.history??[]).length;
  const ar=first?'أهلًا بك في IRAM ✨\n\nيبدو أن رسالتك لم تصلنا بشكل كامل. كيف يمكنني مساعدتك اليوم؟'
    :'عذرًا، رسالتك الأخيرة لم تصلنا بشكل كامل. ممكن ترسلها مرة أخرى؟';
  const en=first?'Welcome to IRAM ✨\n\nIt looks like your message didn’t reach us completely. How can I help you today?'
    :'Sorry, your last message didn’t reach us completely. Could you send it again?';
  const evidence=(context.history??[]).some(message=>/[\u0621-\u064a]|[a-z]{2,}/i.test(message.content));
  return {action:'clarify',reason:'unsupported_message',sources:[],text:!evidence?`${ar}\n\n${en}`:customerLanguage(context)==='ar'?ar:en};
}
/** Voice notes are transcribed; these replies cover notes that could not be. */
const VOICE_REPLIES={
  unclear:{ar:'عذرًا، لم أتمكن من فهم الرسالة الصوتية بوضوح. ممكن ترسلها مرة أخرى أو تكتب استفسارك؟',
    en:'Sorry, I couldn’t make out your voice note clearly. Could you send it again or type your question?'},
  too_long:{ar:'شكرًا لرسالتك الصوتية. هي أطول من أن أستمع إليها، فممكن ترسل رسالة صوتية أقصر أو تكتب استفسارك؟',
    en:'Thank you for your voice note. It’s too long for me to listen to, so could you send a shorter one or type your question?'},
  unavailable:{ar:'عذرًا، لم أتمكن من الاستماع إلى رسالتك الصوتية الآن. يُرجى كتابة استفسارك وسأساعدك فورًا.',
    en:'Sorry, I couldn’t listen to your voice note just now. Please type your question and I’ll be glad to help.'},
} as const;
function mediaReply(context:MessageContext):AgentDecision {
  if(context.type==='unsupported'||context.type==='unknown')return unreadableReply(context);
  if((context.type==='audio'||context.type==='voice')&&context.voiceIssue){
    const reply=VOICE_REPLIES[context.voiceIssue];
    const evidence=[context.text??'',...(context.history??[]).map(message=>message.content)].some(text=>/[\u0621-\u064a]|[a-z]{2,}/i.test(text));
    // Without any wording to go by, both languages are shown.
    return {action:'clarify',reason:'unsupported_message',sources:[],text:!evidence?`${reply.ar}\n\n${reply.en}`:customerLanguage(context)==='ar'?reply.ar:reply.en};
  }
  const kind=context.type==='audio'||context.type==='voice'?'audio':['image','video'].includes(context.type)?'visual':'other';
  const ar={audio:'شكرًا لرسالتك. لا يمكنني الاستماع إلى الرسائل الصوتية حاليًا، لذا يُرجى كتابة استفسارك وسأساعدك فورًا.',
    visual:'شكرًا لرسالتك. لا يمكنني عرض الصور أو الفيديوهات حاليًا، لذا يُرجى كتابة استفسارك أو وصف القطعة التي تسأل عنها وسأساعدك فورًا.',
    other:'شكرًا لرسالتك. يمكنني حاليًا قراءة الرسائل النصية فقط، لذا يُرجى كتابة استفسارك وسأساعدك فورًا.'}[kind];
  const en={audio:'Thank you for your message. I can’t listen to voice notes at the moment, so please type your question and I’ll be glad to help.',
    visual:'Thank you for your message. I can’t view photos or videos at the moment, so please type your question or describe the piece you’re asking about and I’ll be glad to help.',
    other:'Thank you for your message. I can only read text messages at the moment, so please type your question and I’ll be glad to help.'}[kind];
  const evidence=[context.text??'',...(context.history??[]).map(message=>message.content)].some(text=>/[\u0621-\u064a]|[a-z]{2,}/i.test(text));
  return {action:'clarify',reason:'unsupported_message',sources:[],text:!evidence?`${ar}\n\n${en}`:customerLanguage(context)==='ar'?ar:en};
}
const defaultLocations=new GeoLocations();
export const AI_RETRY_DELAYS_MS=[3000,7000] as const;
export const AI_INTENT_TIMEOUT_MS=8000;
export const AI_ANSWER_TIMEOUT_MS=12000;
export const AI_RECOVERY_TIMEOUT_MS=8000;
const defaultRetryDelay=(milliseconds:number)=>new Promise<void>(resolve=>setTimeout(resolve,milliseconds));
function safeRecoveryFallback(context:MessageContext):AgentDecision {
  const ar=customerLanguage(context)==='ar';
  return {action:'clarify',reason:RECOVERY_FALLBACK_REASON,sources:[],text:ar
    ?'وصلتني رسالتك. لم أتمكن من تأكيد الإجابة الآن، لكن يمكنني مساعدتك في المجوهرات، منتجات BTC، الفروع، الصيانة، الاسترجاع والاستبدال، أو التواصل مع أحد ممثلي IRAM. اكتب الخدمة التي تريدها وسأكمل معك.'
    :'I received your message. I could not confirm the answer right now, but I can help with jewelry, BTC products, branches, repairs, returns and exchanges, or contacting an IRAM representative. Tell me which service you need and I’ll continue with you.'};
}
/**
 * A number picked from a numbered list follows that list's own service: a BTC
 * list returns BTC details, a maintenance list adds maintenance hours, and any
 * other list (or a branch without BTC) returns the saved address and map.
 */
function displayedSelectionReply(context:MessageContext,sources:KnowledgeSource[],displayed:NonNullable<ReturnType<typeof displayedBranchSelection>>):AgentDecision|null {
  const service=directoryService(displayed.directory),record=displayed.records.length===1?displayed.records[0]:null;
  if(service==='btc'&&(!record||btcCatalog(sources)?.entries.some(entry=>btcBranchRecords(entry,sources).some(source=>source.id===record.id)))){
    const btc=btcBranchReply(context,sources);if(btc)return btc;
  }
  const detail=directBranchDetail(context,sources,true);
  if(!detail||service!=='maintenance'||!record||detail.action!=='answer')return detail;
  const entry=repairBranchCatalog(sources)?.entries.find(item=>repairBranchRecords(item,sources).some(source=>source.id===record.id));
  if(!entry?.hours)return detail;
  const ar=customerLanguage(context)==='ar';
  return {...detail,text:`${detail.text}\n\n${ar?'مواعيد الصيانة':'Maintenance hours'}: ${ar?arabicSchedule(entry.hours):entry.hours}`};
}
const comparable=(text:string)=>plainNames(text).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
/** A reply that would resend the previous assistant message for a new customer message. */
function repeatsLastReply(context:MessageContext,decision:AgentDecision){
  if(!['answer','clarify'].includes(decision.action)||decision.followUp||decision.reason.startsWith('social_')||!decision.text.trim())return false;
  const text=context.text??'';
  // Picking the same number again, or "ok"/"yes", may legitimately get the same reply.
  if(selectionNumber(text)!=null||isShortAcceptance(text))return false;
  const last=[...(context.history??[])].reverse().find(message=>message.role==='assistant')?.content??'';
  return !!last.trim()&&comparable(last)===comparable(decision.text);
}
/**
 * A detail question without a branch name ("is the branch open?", "مواعيده
 * ايه؟") right after one branch's details means that branch. The classifier
 * sometimes leaves it out, or labels every branch.
 */
function withDiscussedBranch(context:MessageContext,decision:IntentDecision,sources:KnowledgeSource[]):IntentDecision {
  if(decision.intent!=='branch'||decision.branchMode!=='detail')return decision;
  const text=normalizeIntent(context.text??''),branches=sources.filter(source=>branchData(source));
  const everyBranch=branches.length>1&&branches.every(source=>decision.branchLabels.includes(source.label));
  if(decision.branchLabels.length&&!everyBranch)return decision;
  const discussed=!pluralBranches.test(text)&&!maintenancePattern.test(text)&&!matchingBranches(context.text??'',sources).length?currentBranch(context,sources):null;
  return {...decision,branchLabels:discussed?[discussed.label]:[]};
}
export class GroundedStrategy implements ReplyStrategy {
  constructor(private loadSources: SourceLoader, private ledger: UsageLedger, private provider: ModelProvider,
    private purpose: 'whatsapp'|'acceptance' = 'whatsapp', private locations:LocationResolver=defaultLocations,
    private retryDelay:(milliseconds:number)=>Promise<void>=defaultRetryDelay,private clock:()=>Date=()=>new Date()) {}
  async reply(original: MessageContext): Promise<AgentDecision> {
    // Pin the customer's language before any internal rewrite of their text.
    const context=withCustomerLanguage(original);
    const resolved=resolveContinuation(context);
    let decision=await this.generate(resolved);
    for(let attempt=1;attempt<=2&&context.requestKey&&context.eligible!==false&&recoverableFailure(decision.reason);attempt++){
      await this.retryDelay(AI_RETRY_DELAYS_MS[attempt-1]);
      decision=await this.generate(resolved,decision.reason,attempt);
    }
    // Includes cached decisions from older deployments. A verified local
    // continuity reply is safer than silence and does not depend on the model,
    // approved business facts, or another retry inside the serverless deadline.
    if(technicalFailure(decision.reason)){
      const recovery=safeRecoveryFallback(resolved);
      return {...recovery,...(decision.usage?{usage:decision.usage}:{}),text:formatBusinessReply(recovery.text)};
    }
    // Never answer a new message with a verbatim copy of the previous reply
    // (for example a branch block resent for a question about that branch).
    if(repeatsLastReply(resolved,decision)){
      const fresh=await this.generate(resolved,undefined,0,true);
      if(['answer','clarify'].includes(fresh.action)&&!technicalFailure(fresh.reason)&&!repeatsLastReply(resolved,fresh))decision=fresh;
    }
    let followUp=decision;
    if(!decision.followUp&&(decision.action==='handoff'||decision.reason==='missing_business_information')){
      // The ticket names the branch the customer asked about, when there is one.
      let sources:KnowledgeSource[]=[];
      try{sources=await this.loadSources(context.tenantId);}catch{}
      followUp=beginFollowUp(context,withTicketBranch(context,decision,sources));
    }
    return {...followUp,text:followUp.reason.startsWith('social_')?formatReply(followUp.text):formatBusinessReply(followUp.text),
      ...(followUp.attentionSummary?{attentionSummary:formatReply(followUp.attentionSummary)}: {})};
  }
  /** Answers "is it open today?" above the hours it is asked about. */
  private withOpenLead(context:MessageContext,decision:AgentDecision,sources:KnowledgeSource[],service:'btc'|'maintenance'|'jewelry'|null):AgentDecision {
    const lead=decision.action==='answer'?serviceOpenLead(context,sources,service,this.clock()):'';
    return lead?{...decision,text:`${lead}\n\n${decision.text}`}:decision;
  }
  /** A sales ticket while another ticket is open keeps the open one instead of replacing it. */
  private salesTicket(context:MessageContext,decision:AgentDecision):AgentDecision {
    if(decision.action!=='handoff'||!['ready','declined'].includes(context.followUp?.state??''))return decision;
    return activeFollowUpReply(context,'request')??decision;
  }
  private async classifyIntent(context:MessageContext,sources:KnowledgeSource[]):Promise<IntentDecision|null>{
    if(!this.provider.classifyIntent||!context.requestKey)return null;
    const fingerprint=catalogFingerprint(sources);
    let request:string;
    try{request=buildIntentRequest(context,sources);}catch{return null;}
    const key=`${context.requestKey.slice(0,160)}:intent:${fingerprint}`;
    const reservation=await this.ledger.reserve(context.tenantId,key,this.purpose);
    if(reservation.status==='completed')return isStoredIntentDecision(reservation.decision,fingerprint)?reservation.decision:null;
    if(reservation.status!=='new'||!reservation.id)return null;
    const start=Date.now();
    try{
      const result=await this.provider.classifyIntent(request,{timeoutMs:AI_INTENT_TIMEOUT_MS});
      const allowed=new Set(sources.map(source=>source.label));
      if(result.decision.branchLabels.some(label=>!allowed.has(label)))throw new ModelFailure('openai_invalid_intent',result);
      const contactName=validatedContactName(result.decision,context.text??'')??'';
      const repeatFollowup=!!result.decision.repeatFollowup&&['human_followup','complaint'].includes(result.decision.intent);
      const stored:StoredIntentDecision={kind:'intent_classification',catalogFingerprint:fingerprint,...result.decision,contactName,repeatFollowup};
      await this.ledger.finish(context.tenantId,reservation.id,{state:'completed',input:result.input,output:result.output,
        latency:Date.now()-start,decision:stored,error:null});
      return stored;
    }catch(error){
      const known=error instanceof ModelFailure?error:new ModelFailure('openai_intent_unknown');
      await this.ledger.finish(context.tenantId,reservation.id,{state:'failed',input:known.usage?.input??null,output:known.usage?.output??null,
        latency:Date.now()-start,decision:null,error:known.code});
      return null;
    }
  }
  private async generate(context: MessageContext, recoveryReason?:string, recoveryAttempt=0, fresh=false): Promise<AgentDecision> {
    if (context.eligible === false) return fallback(context, 'ineligible', 'suppress');
    const careerIntent=isCareerEnquiry(context.text??'');
    // Reactions and stickers are acknowledgements, not questions, and WhatsApp
    // reports an edited or deleted message as its own event: stay quiet instead
    // of answering them with a "no confirmed information" reply.
    if (['reaction','sticker','edit','revoke'].includes(context.type)) return {text:'',action:'suppress',reason:'non_verbal_message',sources:[]};
    // A tapped survey rating gets a thank-you that fits the score. Any other
    // tapped option (an old or repeated survey tap) needs no reply.
    if (context.type==='interactive') return context.surveyRating
      ?{text:surveyThanks(context.surveyRating.score,context.surveyRating.language),action:'clarify',reason:'social_survey_thanks',sources:[]}
      :{text:'',action:'suppress',reason:'unrecognized_interactive_reply',sources:[]};
    // A transcribed voice note is answered like the same words typed.
    const transcribed=context.type==='audio'&&!!context.text?.trim();
    if ((!['text','location'].includes(context.type)&&!transcribed) || !context.text?.trim()) return mediaReply(context);
    if (!context.requestKey) return fallback(context, 'missing_request_identity');
    if (transcribed&&Buffer.byteLength(context.text, 'utf8') > 3500) return mediaReply({...context,voiceIssue:'too_long'});
    if (Buffer.byteLength(context.text, 'utf8') > 3500) return fallback(context, 'message_too_long');
    // Exact standalone greetings and thanks describe the latest turn completely.
    // Resolve them before classification so stale issue history (or a cached
    // classifier result) can never reopen a completed personal follow-up.
    const social=socialReply(context.text,context.history);if(social)return social;
    // Prices are confirmed by a sales advisor at a branch, not by the assistant:
    // the reply points to the online shop and asks which branch is closest. This
    // also explains an immediate "why?" from older conversations that entered
    // contact collection before the price policy existed.
    const explainPrice=asksWhyNoPrice(context);
    if(explainPrice||directPriceQuestion(context.text)){
      let loaded:KnowledgeSource[]=[];
      try{loaded=await this.loadSources(context.tenantId);}catch{}
      return this.salesTicket(context,salesEnquiryReply(context,loaded,'price',{explain:explainPrice}));
    }
    // A completed ticket stays singular while normal questions continue through
    // the regular business routes. Only another handoff request or a delayed-
    // contact complaint is intercepted here.
    const activeTicket=activeFollowUpReply(context);if(activeTicket)return activeTicket;
    // Career collection was retired: ignore any legacy in-progress career form and answer from the approved FAQ instead.
    // A new hiring/HR question also exits any unrelated contact-collection flow.
    const contactReply=context.followUp?.purpose==='career'||careerIntent?null:continueFollowUp(context);
    // Phone numbers remain deterministically validated, but every newly proposed
    // personal name is held until the semantic classifier confirms it. This keeps
    // ordinary statements, places and acknowledgements out of the name field.
    const proposedName=contactReply?.followUp?.name&&!context.followUp?.name;
    if(contactReply&&!proposedName)return contactReply;
    let sources:KnowledgeSource[]=[],knowledgeUnavailable=false;
    try {
      const loaded=await this.loadSources(context.tenantId);
      sources=loaded;
    }
    catch { knowledgeUnavailable=true; }
    // Employment and HR requests use the approved hiring FAQ. They must win over
    // generic phrases such as "reach the HR department", which also resemble a
    // request for a person and previously opened an unnecessary follow-up.
    if(careerIntent){
      if(knowledgeUnavailable)return fallback(context,'knowledge_unavailable');
      return careerFaqReply(context,sources,true)??fallback(context,'career_information_unavailable');
    }
    // The branch the customer picks after a price or product question opens a
    // ticket for that branch's sales advisor.
    const salesPick=knowledgeUnavailable||contactReply?null:salesSelectionReply(context,sources);
    if(salesPick)return this.salesTicket(context,salesPick);
    if(!this.provider.classifyIntent){
      const attention=detectAttention(context.text);
      if(attention)return {...fallback(context,attention,'handoff'),attentionSummary:summarizeAttention(context.text,attention)};
    }
    // Preserve the original nearest-branch request when the customer is answering
    // our product question. This must run before the generic product continuation,
    // otherwise a one-word "jewelry" answer incorrectly expands into every branch.
    // When the place cannot be resolved locally, defer to the semantic pass
    // below (it may correct spelling or locate a wider region) before asking.
    if(!knowledgeUnavailable&&!fresh){
      const distance=await branchDistanceReply(context,sources,this.locations,null,{deferUnresolved:!!this.provider.classifyIntent});if(distance)return distance;
    }
    const nearestContinuation=!knowledgeUnavailable&&continuesNearestBranch(context);
    if(nearestContinuation&&!fresh){
      const contextualNearest=await nearestBranchReply(context,sources,this.locations,null,null,{deferUnresolved:!!this.provider.classifyIntent});
      if(contextualNearest)return contextualNearest;
    }
    // A displayed number is structured conversation state, not a fresh intent
    // for the classifier to reinterpret. Resolve every numeric follow-up against
    // the latest retained directory, including the second, third, or later pick.
    const displayed=knowledgeUnavailable||fresh?null:displayedBranchSelection(context,sources);
    if(displayed){
      const selected=displayedSelectionReply(context,sources,displayed);
      if(selected)return selected;
    }
    if(!knowledgeUnavailable&&!fresh){
      const services=branchServicesReply(context,sources);if(services)return services;
    }
    // A product choice answering our own branch-routing question is deterministic context, not a new support intent.
    if(!knowledgeUnavailable&&!fresh&&!nearestContinuation&&isProductChoiceContinuation(context)){
      const branchDirectory=directJewelryDirectory(context,sources);if(branchDirectory)return branchDirectory;
      const branchDetail=directBranchDetail(context,sources);if(branchDetail)return branchDetail;
    }
    // Product definitions and comparisons are explicit informational requests.
    // Do not let an advisory classifier reinterpret “what is BTC?” as online
    // shopping or a branch-directory request.
    const classified=isProductDifferenceFollowUp(context)?null:await this.classifyIntent(context,sources);
    const useClassification=classified&&classified.confidence>=0.6?withDiscussedBranch(context,classified,sources):null;
    const routed=useClassification?contextForIntent(context,useClassification,sources):context;
    const classifiedProduct=explicitProduct(context.text??'')??(useClassification?.product==='btc'||useClassification?.product==='jewelry'?useClassification.product:null);
    const classifiedNearest=useClassification?.intent==='nearest_branch';
    const classifiedOrigin=classifiedNearest
      ?{evidence:useClassification.originEvidence,query:useClassification.originQuery,latitude:useClassification.originLatitude,longitude:useClassification.originLongitude}:null;
    if(!knowledgeUnavailable&&!fresh){
      const distance=await branchDistanceReply(context,sources,this.locations,useClassification
        ?{evidence:useClassification.originEvidence,query:useClassification.originQuery,latitude:useClassification.originLatitude,longitude:useClassification.originLongitude}:null);
      if(distance)return distance;
    }
    // The customer is answering our own nearest-branch question. Finish that
    // request with the semantic origin unless the classifier confidently found
    // a different purpose (for example asking for a person instead).
    if(nearestContinuation&&!fresh&&(!useClassification||['nearest_branch','branch','ambiguous'].includes(useClassification.intent))){
      const nearest=await nearestBranchReply(context,sources,this.locations,classifiedProduct,classifiedOrigin,{classified:true});
      if(nearest)return nearest;
    }
    if(contactReply&&proposedName){
      if(useClassification?.intent==='contact_details'){
        const validated=continueFollowUp(context,{validatedName:validatedContactName(useClassification,context.text??'')});
        return validated??repeatFollowUp(context)??contactReply;
      }
      // A missing/failed semantic classification must never cause a locally
      // guessed name to be persisted. Keep collecting without mutating details.
      if(!useClassification&&!matchingBranches(context.text??'',sources).length)return repeatFollowUp(context)??contactReply;
    }
    // A customer who declined to share details may still send them a moment
    // later. Validated details reopen the same ticket instead of being ignored.
    if(useClassification?.intent==='contact_details'&&context.followUp?.state==='declined'){
      const resumed=continueFollowUp({...context,followUp:{...context.followUp,state:'collecting'}},{validatedName:validatedContactName(useClassification,context.text??'')});
      if(resumed?.followUp&&(resumed.followUp.name!==context.followUp.name||resumed.followUp.phone!==context.followUp.phone))return resumed;
    }
    if(useClassification?.intent==='career'){
      if(knowledgeUnavailable)return fallback(context,'knowledge_unavailable');
      return careerFaqReply(context,sources,true)??fallback(context,'career_information_unavailable');
    }
    if(useClassification?.intent==='human_followup'||useClassification?.intent==='complaint'){
      const existingTicket=activeFollowUpReply(context,useClassification.repeatFollowup?'delayed':'request',useClassification.intent==='complaint');
      if(existingTicket)return existingTicket;
      const reason=useClassification.intent==='complaint'?'complaint':'human_requested';
      return {...fallback(context,reason,'handoff'),attentionSummary:useClassification.summary||summarizeAttention(context.text,reason),
        contactName:validatedContactName(useClassification,context.text??'')??undefined,repeatFollowup:!!useClassification.repeatFollowup};
    }
    if(useClassification?.intent==='greeting'||useClassification?.intent==='thanks'){
      return socialReply(useClassification.normalizedQuery,context.history,useClassification.intent)!;
    }
    if(useClassification?.intent==='unrelated')return fallback(context,'answer_not_supported');
    // Price and stock questions go to a branch's sales advisor. A question
    // whether gold bars or coins are available is answered from the BTC branches.
    if(!knowledgeUnavailable&&(useClassification?.intent==='price_enquiry'
      ||(useClassification?.intent==='product_enquiry'&&classifiedProduct!=='btc')))
      return this.salesTicket(context,salesEnquiryReply(context,sources,useClassification.intent==='price_enquiry'?'price':'availability'));
    // Ambiguity from the compact classifier is advisory, not a terminal answer.
    // Let the grounded answer model review the request alongside relevant approved
    // knowledge. It can still ask one clarification when the request is genuinely
    // unclear, while broad but valid questions are no longer blocked from their FAQ.
    // A detail question without a branch: answer it when the detail is shared
    // by the branches offering that service, and ask which branch otherwise.
    const asksMaintenance=maintenancePattern.test(normalizeIntent(context.text??''));
    if(useClassification?.intent==='branch'&&useClassification.branchMode==='detail'&&!useClassification.branchLabels.length&&!asksMaintenance){
      const service=continuesRepairService(context)&&!explicitProduct(context.text??'')?'maintenance':classifiedProduct??latestServiceContext(context);
      const shared=knowledgeUnavailable?null:sharedBranchDetailReply(context,sources,useClassification.branchDetail,service);
      return shared?this.withOpenLead(context,shared,sources,service):scopeClarification(context,true);
    }
    if(!useClassification){
      const attention=detectAttention(context.text);
      if(attention)return {...fallback(context,attention,'handoff'),attentionSummary:summarizeAttention(context.text,attention)};
    }
    if(knowledgeUnavailable)return fallback(context,'knowledge_unavailable');
    if (!sources.length) return knowledgeGap(context, customerLanguage(context) === 'ar'
      ? 'لا توجد معلومات معتمدة منشورة للمساعد. راجع سؤال العميل وأضف المعلومات المطلوبة.'
      : 'No approved business information is published for the assistant. Review the customer’s question and add the required information.');
    const available = sources;
    const career=careerFaqReply(context,available);if(career)return career;
    // Template replies are skipped when one of them would have repeated the
    // previous message: the model then answers the new question directly.
    if(!fresh){
      const openNow=branchOpenNowReply(routed,available,this.clock(),context.text);if(openNow)return openNow;
      const repair=repairFaqReply(context,available,useClassification?.intent==='repair');if(repair)return this.withOpenLead(context,repair,available,'maintenance');
      const links=offeredLinks(context,available,useClassification?.intent==='online_links');if(links)return links;
      // "Which branches?" right after a maintenance question means maintenance
      // branches, even when an older turn mentioned BTC or jewelry.
      if(branchScope(routed,available)==='directory'&&latestServiceContext(context)==='maintenance'&&useClassification?.intent!=='nearest_branch'
        &&(continuesRepairService(context)||!matchingBranches(context.text??'',available).length)){
        const maintenance=repairFaqReply(routed,available,true);if(maintenance)return maintenance;
      }
      if(needsProductQuestion(routed,available))return productQuestion(context);
      // Native coordinates and Maps URLs remain verbatim. A typed-area correction
      // is accepted only through the evidence-grounded validation in the resolver.
      const nearest=await nearestBranchReply(context,available,this.locations,classifiedProduct,classifiedOrigin,{classified:classifiedNearest});if(nearest)return nearest;
      // Preserve the customer's current area wording. Product intent can still be
      // inherited from history, while a classifier rewrite must not broaden a
      // Tagamo3/New Cairo request back into the complete BTC directory.
      const btcReply=btcBranchReply(routed,available,{availability:useClassification?.intent==='product_enquiry',original:context.text});if(btcReply)return btcReply;
      // A particular coin or bar ("stitch coin 8 gm") is confirmed by the branch, like any other piece.
      if(useClassification?.intent==='product_enquiry')return this.salesTicket(context,salesEnquiryReply(context,available,'availability'));
      const branchDirectory=directJewelryDirectory(routed,available);if(branchDirectory)return branchDirectory;
      const branchDetail=directBranchDetail(routed,available);if(branchDetail)return branchDetail;
    }
    // A straightforward return/exchange/refund request is a policy workflow, not
    // a complaint. Restrict its evidence to the approved returns FAQ so an
    // unrelated record cannot outrank the policy or reopen personal follow-up.
    const selection = useClassification?.intent==='returns'
      ? selectReturnsKnowledge(routed,available)
      : selectKnowledge(routed, available);
    sources = selection.sources;
    if (!sources.length) return useClassification?.intent==='returns'||selection.excludedByScope===available.length
      ? knowledgeGap(context,customerLanguage(context)==='ar'
        ? 'طلب العميل يخص الاسترجاع أو الاستبدال، لكن سياسة الاسترجاع المعتمدة غير منشورة للمساعد.'
        : 'The customer asked about a return or exchange, but no approved returns policy is published for the assistant.')
      : fallback(context,'knowledge_selection_empty');
    let request: string;
    const answerClassification=useClassification?.intent==='ambiguous'?undefined:useClassification??undefined;
    try { request = buildRequest(routed, sources, selection.coverage,recoveryReason,recoveryAttempt,answerClassification,context.text,fresh); } catch { return fallback(context, 'context_too_large'); }
    // Each attempt has a stable, separately budgeted key. Replayed jobs reuse all attempts.
    const reservation = await this.ledger.reserve(context.tenantId, recoveryAttempt?`${context.requestKey}:recovery:${recoveryAttempt}`:fresh?`${context.requestKey}:fresh`:context.requestKey, this.purpose);
    if (reservation.status === 'completed') {
      const decision = reservation.decision;
      if (!isAgentDecision(decision)||!sourcesCurrent(decision, available)) return fallback(context, 'cached_knowledge_changed');
      // A model-written branch list for a non-branch question is an invalid
      // answer, not customer ambiguity. Send it through silent recovery rather
      // than asking the customer to repeat a request that was already clear.
      return unsolicitedBranches(routed,decision,available)?fallback(context,'invalid_intent_action'):renderBranchAnswer(routed,decision,available);
    }
    if (reservation.status !== 'new' || !reservation.id) return fallback(context, reservation.status==='failed'&&reservation.errorCode?reservation.errorCode:`ai_${reservation.status}`);
    const start = Date.now();
    let result: Awaited<ReturnType<ModelProvider['complete']>>;
    try { result = await this.provider.complete(request,{timeoutMs:recoveryAttempt?AI_RECOVERY_TIMEOUT_MS:AI_ANSWER_TIMEOUT_MS}); }
    catch (error) {
      const known = error instanceof ModelFailure ? error : new ModelFailure('openai_unknown_failure');
      await this.ledger.finish(context.tenantId, reservation.id, { state: 'failed', input: known.usage?.input ?? null,
        output: known.usage?.output ?? null, latency: Date.now()-start, decision: null, error: known.code });
      return fallback(context, known.code);
    }
    const selected = [...new Set(result.decision.sourceLabels)].map(label => sources.find(s => s.label === label));
    const invalidSources = selected.some(s => !s) || (result.decision.action === 'answer' && !selected.length);
    let decision: AgentDecision;
    if(result.decision.action==='career')decision=careerFaqReply(context,available,true)??fallback(context,'answer_not_supported');
    else if (invalidSources) decision = fallback(context, 'invalid_source_reference');
    else if (result.decision.action === 'knowledge_gap') {
      decision = result.decision.sourceLabels.length ? fallback(context, 'invalid_source_reference')
        : knowledgeGap(context, result.decision.summary, selection.coverage.omittedSourceCount > 0);
    }
    else if(useClassification?.intent==='returns'&&(result.decision.action==='handoff'||result.decision.action==='complaint'))
      decision=fallback(context,'invalid_intent_action');
    else if (result.decision.action === 'unavailable' || result.decision.action === 'handoff' || result.decision.action === 'complaint')
      decision = fallback(context, result.decision.action === 'complaint' ? 'complaint' : result.decision.action === 'handoff' ? 'human_requested' : 'answer_not_supported', result.decision.action === 'complaint' ? 'handoff' : result.decision.action);
    else decision = { text: formatReply(protectBranchNames(formatBranchReply(result.decision.text,result.decision.branchLines),available),{keepNameMarks:true}), action: result.decision.action, reason: 'approved_knowledge',
      sources: selected.map(s => ({ id: s!.id, kind: s!.kind, updatedAt: s!.updatedAt })) };
    if (decision.action === 'handoff' && result.decision.summary?.trim()) decision.attentionSummary = result.decision.summary.trim();
    if(unsolicitedBranches(routed,decision,available,result.decision.branchLines))decision=fallback(context,'invalid_intent_action');
    if(decision.action==='answer'&&productIntent(routed)==='btc'&&branchScope(routed,available)==='directory'&&!selected.some(s=>s?.kind==='faq'&&bullionPattern.test(normalizeIntent(s.content))))decision=knowledgeGap(context);
    const lastAssistant=[...(context.history??[])].reverse().find(m=>m.role==='assistant')?.content;
    if(lastAssistant&&isShortAcceptance(context.text??'')&&normalizeIntent(plainNames(decision.text))===normalizeIntent(plainNames(lastAssistant)))decision=scopeClarification(context);
    const rendered=renderBranchAnswer(routed,decision,available);
    const usedBranchRecord=rendered.text!==decision.text;decision=rendered;
    // Never let the model invent a link, even when it names a valid source.
    if (hasUnsupportedLink(decision.text,selected.filter((s):s is KnowledgeSource=>!!s))) decision = fallback(context, 'unsupported_link');
    if (decision.text.length>4096) decision=fallback(context,'context_too_large');
    if (!usedBranchRecord && replyLanguage(decision.text) !== customerLanguage(context)) decision = fallback(context, 'wrong_response_language');
    decision.usage = { model: AI_MODEL, inputTokens: result.input, outputTokens: result.output, costNano: modelCostNano(result.input,result.output) };
    await this.ledger.finish(context.tenantId, reservation.id, { state: 'completed', input: result.input,
      output: result.output, latency: Date.now()-start, decision, error: null });
    return decision;
  }
}
