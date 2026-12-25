import type {AgentDecision} from './contracts';
import type {MessageContext} from '../messaging/types';
import {selectionNumber} from './branch-dialogue';
import {normalizeIntent} from './branch-scope';
import {replyLanguage,customerLanguage} from './language';

export interface FollowUpDetails {state:'collecting'|'ready'|'declined';name:string|null;phone:string|null;purpose?:'career';role?:string|null}
export interface FollowUpContext extends FollowUpDetails {reason:string;summary:string}
const digits=(text:string)=>text.replace(/[٠-٩۰-۹]/g,c=>String(c.charCodeAt(0)-(c<='٩'?1632:1776)));
const labelledPhone=/(?:phone|contact number|call me|رقمي|تليفوني|رقم (?:التليفون|الموبايل|الهاتف|التواصل))/i;
export function contactPhone(text:string):string|null {
  const candidates=digits(text).match(/(?:\+|00)?\d[\d ()-]{5,}\d/g)??[];
  if(candidates.length!==1)return null;
  let phone=candidates[0].replace(/\D/g,'');
  if(phone.startsWith('00'))phone=phone.slice(2);
  if(/^01[0125]\d{8}$/.test(phone))phone='20'+phone.slice(1);
  return /^[1-9]\d{6,14}$/.test(phone)?phone:null;
}
function contactName(text:string,allowPlain:boolean):string|null {
  const explicit=text.match(/(?:my name is|name\s*:|اسمي|إسمي|الاسم\s*:)\s*([\p{L}\p{M}][\p{L}\p{M}'’ -]{1,79})/iu)?.[1];
  const candidate=(explicit??(allowPlain?text.replace(/(?:\+|00)?[\d٠-٩۰-۹][\d٠-٩۰-۹ ()-]{5,}[\d٠-٩۰-۹]/g,'').replace(/[,،\n]/g,' ').trim():''))
    .replace(/\s+(?:and|phone|number|رقمي|ورقمي|رقم|تليفوني).*$/iu,'').trim();
  if(!/^[\p{L}\p{M}][\p{L}\p{M}'’ -]{1,79}$/u.test(candidate)||candidate.split(/\s+/).length>5)return null;
  if(/\b(?:hi|hello|thanks|no|yes|yeah|yep|of\s*course|ofcourse|certainly|absolutely|okay|ok|alright|branches|branch|price|where|when|what|how|please|help|online|website|links?|send|sure|jewelry|bullion|btc|don't|not)\b|(?:فروع|سعر|فين|امتي|متى|ازاي|شكرا|اهلا|عايز|عاوز|مش|رقم|تمام|طبعاً|طبعا|أكيد|اكيد|اون ?لاين|ابعت|ياريت|يا ريت|ماشي|ايوه|حاضر|حاضرين|روابط|موقع|سبائك|سبايك|مجوهرات|الاسكندريه|الاسكندرية|الغردقه|الغردقة)/iu.test(candidate))return null;
  return candidate;
}
function isAcknowledgement(text:string){
  return /^(?:yes|yeah|yep|of\s*course|ofcourse|sure|certainly|absolutely|okay|ok|alright|fine|تمام|طبعاً|طبعا|أكيد|اكيد|ايوه|أيوه|اه|آه|ماشي|حاضر|حاضرين)[.!،,؟? ]*$/iu.test(text.trim());
}
function followUpArabic(context:MessageContext){
  // While a contact form is open, keep the form's own language for short
  // replies such as digits, names or acknowledgements.
  const lastAssistant=[...(context.history??[])].reverse().find(m=>m.role==='assistant')?.content;
  if(context.followUp?.state==='collecting'&&lastAssistant)return replyLanguage(lastAssistant)==='ar';
  return customerLanguage(context)==='ar';
}
function asksContactTiming(text:string){
  const normalized=normalizeIntent(text);
  return /\b(?:when|how soon)\b.{0,45}\b(?:call|contact|reach|reply|get back)\b|\b(?:call|contact|reach|get back)\b.{0,45}\bwhen\b/i.test(normalized)
    || /(?:امتي|متى).{0,24}(?:هيكلمني|هتكلمني|هيتصل|هتتصل|هيتواصل|هتتواصل|حد|مندوب|ممثل)|(?:هيكلمني|هتكلمني|هيتصل|هتتصل|هيتواصل|هتتواصل|حد|مندوب|ممثل).{0,24}(?:امتي|متى)/i.test(normalized);
}
function asksFollowUpReason(text:string){
  return /^(?:why|why is that|how come|ليه|ليه كده|ليه كدا|لماذا)[.!،,؟? ]*$/i.test(normalizeIntent(text).trim());
}
function followUpReasonReply(context:MessageContext,current:FollowUpContext):AgentDecision {
  const pending=reply(context,current.reason,current.summary,current,false,false);
  const question=pending.text.split('\n\n').at(-1)??pending.text;
  const ar=followUpArabic(context);
  const explanation=current.reason==='missing_business_information'
    ?ar?'لأن المعلومة المطلوبة غير متاحة للمساعد الذكي بشكل مؤكد حاليًا، تم تحويل طلبك حتى يتمكن أحد ممثلي IRAM من تزويدك بالمعلومة الصحيحة.':'Because the requested information is not currently confirmed for the AI assistant, your request was referred so an IRAM representative can provide the correct information.'
    :current.reason==='complaint'
      ?ar?'لأن رسالتك تتضمن مشكلة تحتاج إلى مراجعة شخصية، سيتابعها أحد ممثلي IRAM معك مباشرة.':'Because your message describes an issue that needs personal review, an IRAM representative will follow it up with you directly.'
      :ar?'لأنك طلبت التحدث مع شخص من فريق IRAM، بدأنا طلب المتابعة الشخصية.':'Because you asked to speak with a person from the IRAM team, a personal follow-up was started.';
  return {...pending,text:`${explanation}\n\n${question}`};
}
function reply(context:MessageContext,reason:string,summary:string,details:FollowUpDetails,repeatFollowup=false,includeIntro=true,customIntro?:string):AgentDecision {
  const ar=followUpArabic(context);
  let text:string;
  if(details.purpose==='career'&&!details.role&&details.state==='collecting')text=ar
    ? 'يسعدنا اهتمامك بالانضمام إلى فريق IRAM.\n\nما الوظيفة أو الدور الذي ترغب في التقدم إليه؟'
    : 'Thank you for your interest in joining IRAM.\n\nWhich role would you like to apply for?';
  else if(details.purpose==='career'&&details.state==='ready')text=ar
    ? 'شكرًا لك. تم تسجيل الوظيفة التي تهتم بها، إلى جانب اسمك ورقم التواصل.\n\nسيتواصل معك فريق IRAM إذا توفرت فرصة مناسبة لهذا الدور.'
    : 'Thank you. Your preferred role, name and contact number have been saved.\n\nThe IRAM team will contact you if a suitable opportunity becomes available.';
  else if(details.state==='ready')text=ar
    ? 'سيتواصل معك أحد ممثلي IRAM خلال 24 ساعة.'
    : 'One of our representatives will contact you within the next 24 hours.';
  else if(details.state==='declined')text=ar
    ? 'مشاركة بيانات التواصل اختيارية. طلبك موجود بالفعل لدى فريق IRAM، وسيتواصل معك أحد ممثلينا هنا.'
    : 'Sharing your contact details is optional. Your request is already with the IRAM team, and one of our representatives will follow up with you here.';
  else {
    const intro=details.purpose==='career'?(ar?'يسعدنا اهتمامك بالانضمام إلى فريق IRAM.':'Thank you for your interest in joining IRAM.')
      :repeatFollowup
        ?ar?'نعتذر لأنك ما زلت في انتظار التواصل. طلبك قيد المتابعة، ونحتاج فقط إلى استكمال بيانات التواصل.':'I’m sorry you are still waiting. Your request is active, and we only need to complete your contact details.'
        :customIntro??(ar?'سيتابع أحد ممثلي IRAM طلبك بصورة شخصية.':'An IRAM representative will assist you personally.');
    const question=!details.name&&!details.phone
      ? ar?'يرجى إرسال اسمك ورقم الهاتف الأنسب للتواصل.':'Please share your name and preferred phone number.'
      : !details.name?ar?'يرجى إرسال اسمك لاستكمال طلب المتابعة.':'Please share your name to complete the follow-up request.'
      : ar?'شكرًا لك. يرجى إرسال رقم هاتف صحيح للتواصل، مع إضافة كود الدولة إذا كان الرقم خارج مصر.':'Thank you. Please share a valid phone number, including the country code if it is outside Egypt.';
    text=includeIntro?`${intro}\n\n${question}`:question;
  }
  return {text,action:details.state==='collecting'?'clarify':'handoff',reason,sources:[],attentionSummary:summary,followUp:{state:details.state,name:details.name,phone:details.phone,...(details.purpose?{purpose:details.purpose,role:details.role??null}:{})}};
}
function contactTimingReply(context:MessageContext,current:FollowUpContext):AgentDecision {
  const pending=reply(context,current.reason,current.summary,current,false,false);
  const question=pending.text.split('\n\n').at(-1)??pending.text;
  const timing=followUpArabic(context)
    ? 'بعد استكمال الاسم ورقم الهاتف الصحيح، سيتواصل معك أحد ممثلي IRAM خلال 24 ساعة.'
    : 'After your name and a valid phone number are complete, an IRAM representative will contact you within 24 hours.';
  return {...pending,text:`${timing}\n\n${question}`};
}
/**
 * A question the assistant cannot confirm, or a complaint, while a ticket is
 * already with the team: it is added to that ticket, so the team sees it and
 * the customer is not asked for the same name and phone again.
 */
function addToOpenTicket(context:MessageContext,decision:AgentDecision):AgentDecision|null {
  const current=context.followUp;
  if(!current||current.purpose==='career'||!['ready','declined'].includes(current.state))return null;
  const complaint=decision.reason==='complaint';
  if(!complaint&&decision.reason!=='missing_business_information')return null;
  const ar=followUpArabic(context),added=(decision.attentionSummary?.trim()||(context.text??'').trim()).slice(0,300);
  const summary=current.summary?.trim()?`${added}\n${ar?'الطلب السابق':'Earlier request'}: ${current.summary.trim()}`.slice(0,480):added;
  const text=complaint
    ?ar?'نأسف لسماع ذلك. تمت إضافة شكواك إلى طلبك لدى فريق IRAM، وسيتواصل معك أحد ممثلينا قريبًا.\n\nإذا رغبت، اكتب تفاصيل المشكلة هنا حتى تكون أمام الفريق عند التواصل معك.'
      :'I’m sorry to hear that. Your complaint has been added to your request with the IRAM team, and one of our representatives will be in touch soon.\n\nIf you’d like, share the details of the issue here so the team has them when they contact you.'
    :ar?'هذه المعلومة غير مؤكدة لديّ حاليًا، لذلك أضفت سؤالك إلى طلبك لدى فريق IRAM، وسيؤكدها لك أحد ممثلينا عند التواصل معك.'
      :'I don’t have confirmed information about this, so I’ve added your question to your request with the IRAM team. One of our representatives will confirm it when they contact you.';
  return {...reply(context,complaint||current.reason==='complaint'?'complaint':decision.reason,summary,current,false,false),text,usage:decision.usage};
}
export function beginFollowUp(context:MessageContext,decision:AgentDecision):AgentDecision {
  const added=addToOpenTicket(context,decision);if(added)return added;
  const existing=context.followUp?.state==='collecting'?context.followUp:undefined;
  // Names reach this point only after the semantic classifier copied and
  // validated the customer's actual name from the current message.
  const name=existing?.name??decision.contactName??null;
  // Say why the team is needed: the customer's question is not answered yet.
  const intro=decision.followUpIntro??(decision.reason==='missing_business_information'?followUpArabic(context)
    ?'هذه المعلومة غير مؤكدة لديّ حاليًا، لذلك سيتابع معك أحد ممثلي IRAM ليؤكدها لك.'
    :'I don’t have confirmed information about this, so an IRAM representative will follow up with you to confirm it.':undefined);
  const phone=existing?.phone??((name||labelledPhone.test(context.text??''))?contactPhone(context.text??''):null);
  return {...reply(context,decision.reason,decision.attentionSummary??'The customer needs personal help with this request.',
    {state:name&&phone?'ready':'collecting',name,phone},decision.repeatFollowup,!existing||!!decision.repeatFollowup||!!intro,intro),usage:decision.usage};
}
export function continueFollowUp(context:MessageContext,options?:{validatedName:string|null}):AgentDecision|null {
  const current=context.followUp;if(current?.state!=='collecting')return null;
  const text=context.text?.trim()??'';
  if(/^(?:no thanks|skip|no|nope|لا+|لأ|لاء|لا شكرا|لا شكرًا)[.!؟? ]*$|(?:don't|do not|won't|rather not).{0,20}(?:share|give).{0,20}(?:number|name|details)|(?:مش|لا).{0,15}(?:هدي|هقول|اشارك)|بدون رقم|مش حابب.{0,20}(?:رقم|بيانات|اسم)/i.test(text))
    return reply(context,current.reason,current.summary,{...current,state:'declined'},false,false);
  if(current.purpose!=='career'&&asksFollowUpReason(text))return followUpReasonReply(context,current);
  if(current.purpose!=='career'&&asksContactTiming(text))return contactTimingReply(context,current);
  if(current.purpose==='career'&&!current.role){
    // A role is user-provided text, not an inferred vacancy. New questions can leave this flow.
    if(!text||text.length>120||/[?؟]/.test(text)||/\b(?:where|when|branches|hours|price)\b|(?:فروع|مواعيد|سعر|فين الفرع)/i.test(text))return null;
    if(isCareerEnquiry(text)||contactPhone(text)||/^(?:hi|hello|thanks|yes|yeah|sure|اه|آه|ايوه|أيوه|اهلا|شكرا|تمام)[.!؟? ]*$/i.test(text))return reply(context,current.reason,current.summary,current,false,false);
    const role=text.replace(/[;؛]/g,'،');
    return reply(context,'career_application',`Job enquiry: desired role “${role}”. Contact only if this role is needed.`,{...current,role},false,false);
  }
  const lastAssistant=[...(context.history??[])].reverse().find(m=>m.role==='assistant')?.content??'';
  const wasAskedForContact=/your name|phone number|ممكن اسمك|اسمك|رقم (?:التليفون|تليفون|الهاتف|الموبايل|التواصل)/.test(lastAssistant);
  // Agreement is not contact data. Keep the form conversational and ask only
  // for the fields that are still missing instead of storing words like
  // “ofcourse” or “sure” as the customer's name.
  if(wasAskedForContact&&isAcknowledgement(text))return reply(context,current.reason,current.summary,current,false,false);
  // A number after a numbered list picks from that list; it is not a phone number.
  const listed=lastAssistant.split('\n').filter(line=>/^[\s\u200e\u200f]*\d{1,2}[.)]\s+\S/.test(line)).length>1;
  if(listed&&selectionNumber(text)!=null)return null;
  const name=options?options.validatedName:contactName(text,wasAskedForContact&&!current.name);
  const plainPhone=/^[+\d٠-٩۰-۹ ()-]+$/.test(text);
  const phone=plainPhone||name||labelledPhone.test(text)?contactPhone(text):null;
  const contactLike=!!name||!!phone||plainPhone||!text;
  // Let a new business question use normal knowledge handling instead of trapping the user in a form.
  if(!contactLike)return null;
  if(plainPhone&&!phone){
    const pending=reply(context,current.reason,current.summary,current,false,false);
    const invalid=followUpArabic(context)
      ?'رقم الهاتف ده غير صحيح. من فضلك أرسل رقمًا صحيحًا للتواصل، مع إضافة كود الدولة إذا كان الرقم خارج مصر.'
      :'That phone number is not valid. Please enter a valid number, including the country code if it is outside Egypt.';
    return {...pending,text:invalid};
  }
  const details={...current,name:name??current.name,phone:phone??current.phone,state:'collecting' as FollowUpDetails['state']};
  if(details.name&&details.phone)details.state='ready';
  return reply(context,current.reason,current.summary,details,false,false);
}

/** Repeat the active collection question without mutating any saved details. */
export function repeatFollowUp(context:MessageContext):AgentDecision|null {
  const current=context.followUp;
  return current?.state==='collecting'?reply(context,current.reason,current.summary,current,false,false):null;
}

function activeFollowUpFrustration(text:string):boolean {
  const normalized=normalizeIntent(text);
  return /\b(?:no one|nobody).{0,45}(?:called|contacted|replied|got back)|\b(?:still|never).{0,35}(?:waiting|called|contacted)|\b(?:have not|haven't|did not|didn't).{0,35}(?:called|contacted|heard back)/i.test(normalized)
    || /(?:محدش|ماحدش|ولا حد|لسه محدش|مفيش حد).{0,35}(?:كلمني|اتصل|تواصل|رد)|(?:مستني|منتظر).{0,25}(?:من زمان|لسه|حد|اتصال|تواصل)/i.test(normalized);
}

function requestsAnotherFollowUp(text:string):boolean {
  const normalized=normalizeIntent(text);
  return /\b(?:representative|human|real person|agent|team member|ticket|follow[ -]?up|call me|contact me|speak to someone|talk to someone)\b/i.test(normalized)
    || /(?:اكلم|أتكلم|اتكلم).{0,18}(?:حد|شخص|ممثل|مندوب)|(?:حد|ممثل|مندوب).{0,18}(?:يكلمني|يتصل|يتواصل)|(?:تذكرة|طلب متابعة|متابعة شخصية|شكوى جديدة)/i.test(normalized);
}

/** Keep an existing ticket singular while the assistant continues normal business support. */
export function activeFollowUpReply(context:MessageContext,semantic?:'request'|'delayed',complaint=false):AgentDecision|null {
  const current=context.followUp;
  // A new complaint is recorded on the open ticket instead (see addToOpenTicket).
  if(complaint&&semantic==='request'&&current?.reason!=='complaint')return null;
  if(!current||!['ready','declined'].includes(current.state))return null;
  const text=context.text?.trim()??'';
  const frustrated=semantic==='delayed'||activeFollowUpFrustration(text);
  if(!frustrated&&semantic!=='request'&&!requestsAnotherFollowUp(text))return null;
  const ar=customerLanguage(context)==='ar';
  return {action:'clarify',reason:frustrated?'active_followup_delayed':'active_followup_exists',sources:[],text:frustrated
    ?ar
      ?'أنا آسف إنك ما زلت في انتظار التواصل. طلبك ما زال قائمًا لدى فريق IRAM، وسيتواصل معك أحد ممثلينا في أقرب وقت ممكن. وأنا موجود لمساعدتك في أي استفسار آخر في الوقت الحالي.'
      :'I’m sorry you have been left waiting. Your request is still active with the IRAM team, and one of our representatives will contact you as soon as possible. I’m here to help with anything else in the meantime.'
    :complaint
      ?ar
        ?'نأسف لسماع ذلك. طلبك مسجل بالفعل لدى فريق IRAM، وسيتواصل معك أحد ممثلينا قريبًا.\n\nإذا رغبت، اكتب تفاصيل المشكلة هنا حتى تكون أمام الفريق عند التواصل معك.'
        :'I’m sorry to hear that. Your request is already with the IRAM team, and one of our representatives will be in touch soon.\n\nIf you’d like, share the details of the issue here so the team has them when they contact you.'
      :ar
        ?'طلبك مسجل بالفعل لدى فريق IRAM، لذلك لا حاجة لفتح طلب جديد. سيتواصل معك أحد ممثلينا قريبًا.\n\nوأنا هنا لمساعدتك في أي استفسار آخر حتى ذلك الحين.'
        :'Your request is already with the IRAM team, so there is no need to open another one. One of our representatives will be in touch soon.\n\nI’m happy to help with anything else in the meantime.'};
}

export function isCareerEnquiry(text:string):boolean {
  const normalized=normalizeIntent(text);
  // "عندكم شغل؟" on its own asks for a job; "عندكم شغل ايطالي؟" asks about the pieces.
  if(/^(?:هو |هل |لو سمحت )?(?:في|فيه|عندكم|عندك|محتاجين)\s+(?:اي\s+)?(?:شغل|وظايف|وظائف)(?:\s+(?:عندكم|ليا|لي|فاضي|متاح|متاحه))?[.!،,؟?\s]*$/.test(normalized))return true;
  if(/(?:مش|لا)\s+(?:عايز|عاوز|محتاج)\s+(?:شغل|اشتغل)|\b(?:not looking for|don't want) (?:a )?(?:job|work)\b/i.test(normalized))return false;
  return /(?:محتاجين|عايزين|عاوزين|بتحتاجوا|بتدوروا على|بتعينوا).{0,20}(?:عماله|عمال|موظفين|موظف|ناس|حد)|(?:فرصه شغل|تقديم شغل|طلبات توظيف|وظيفه شاغره|وظائف شاغره|قسم التوظيف|اداره الموارد البشريه|الموارد البشريه|موارد بشريه|اتش\s*ار)|\b(?:need|looking for|recruit).{0,20}(?:staff|workers|employees)\b|\bjoin (?:your|the) team\b|(?:محتاج|عايز|عاوز|بدور على|ابحث عن)\s+(?:شغل|وظيفه|وظيفة|عمل)|(?:عايز|عاوز|حابب|ممكن)\s+اشتغل|(?:وظائف|وظايف|توظيف|فرص عمل)|\b(?:hr|human resources?|job|jobs|employment|career|careers|vacanc(?:y|ies)|hiring|recruit(?:er|ers|ing|ment)?|cv|resume|résumé)\b|\b(?:want|wanna|like|looking|apply).{0,25}\bwork (?:at|with|for)\b/i.test(normalized);
}
export function beginCareer(context:MessageContext):AgentDecision {
  return reply({...context,followUp:undefined},'career_application','The customer wants to work at IRAM. Collect the desired role first, then name and phone. Contact only if the role is needed.',
    {purpose:'career',role:null,state:'collecting',name:null,phone:null});
}

/** Recover a yes/no hiring clarification issued before a career flow was persisted. */
export function confirmsCareer(context:MessageContext):boolean {
  if(!/^(?:yes|yeah|yep|sure|correct|اه|ايوه|نعم|تمام)[.!؟? ]*$/i.test(normalizeIntent(context.text??'').trim()))return false;
  const last=[...(context.history??[])].reverse().find(m=>m.role==='assistant')?.content??'';
  return /(?:هل تقصد|تقصد انك|do you mean|are you (?:asking|looking)|would you like)/i.test(normalizeIntent(last))&&/(?:تشتغل|اشتغل|العمل|عماله|وظيفه|job|work|join|hiring)/i.test(normalizeIntent(last));
}
