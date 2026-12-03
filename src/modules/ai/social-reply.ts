import type { AgentDecision } from './contracts';

/** Exact, whole-message matches only: a greeting attached to a question must reach knowledge handling. */
export function socialReply(text:string,history:ReadonlyArray<{role:'user'|'assistant';content:string}>=[],hint?:'greeting'|'thanks'):AgentDecision|null {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/[\p{P}\p{S}]/gu, ' ').replace(/\s+/g, ' ').trim();
  // Canonicalize only conversational shorthand. Keeping this separate from the
  // original text prevents broad substitutions from changing business queries.
  const conversational=normalized.replace(/\b(?:what s|whats)\b/g,'what is').replace(/\b(?:who s|whos)\b/g,'who is').replace(/\b(?:how s|hows)\b/g,'how is')
    .replace(/\bur\b/g,'your').replace(/\bu\b/g,'you').replace(/\br\b/g,'are');
  const identity=/^(?:who are you|who is this|what are you|what is your name|what are you called|may i know your name|are you (?:a )?(?:bot|robot|ai|assistant)|مين انت|من انت|انت مين|انت ايه|اسمك ايه|هل انت (?:بوت|روبوت|مساعد))$/;
  const wellbeing=/^(?:how are you(?: doing)?|how is it going|what is up|wassup|sup|ازيك|ازيكم|عامل ايه|عاملين ايه)$/;
  const greetings = /^(?:hi+|hello+|hey+|hi there|hello there|hey there|good morning|good afternoon|good evening|اهلا|اهلا بيك|اهلا وسهلا|مرحبا|هاي|هلا|السلام عليكم|السلام عليكم ورحمة الله|السلام عليكم ورحمة الله وبركاته|صباح الخير|صباح النور|مساء الخير|مساء النور)$/;
  const thanks = /^(?:(?:ok|okay|alright|تمام) )?(?:thanks|thank you|thanks a lot|thank you so much|thank you very much|thanks so much|many thanks|شكرا|شكرا ليك|شكرا جزيلا|متشكر|متشكرة|تسلم|تسلمي|تسلموا)$/;
  const ar = /\p{Script=Arabic}/u.test(normalized);
  const isThanks=thanks.test(normalized)||hint==='thanks';
  const isWellbeing=wellbeing.test(conversational);
  const isGreeting=isWellbeing||greetings.test(normalized)||hint==='greeting';
  // `clarify` is the existing database-safe action for deterministic, source-free
  // conversational replies. The text answers the identity question directly.
  if(identity.test(conversational))return {action:'clarify',reason:'social_identity',sources:[],text:ar
    ? 'أنا مساعد IRAM الرقمي، وموجود لمساعدتك في أي استفسار عن منتجاتنا وخدماتنا.'
    : 'I’m IRAM’s digital assistant, here to help with any question about our products and services.'};
  if(isWellbeing)return {action:'clarify',reason:'social_greeting',sources:[],text:ar
    ? 'أنا بخير، شكرًا لسؤالك.\n\nكيف يمكنني مساعدتك؟'
    : 'I’m doing well, thank you for asking.\n\nHow may I assist you?'};
  if(isGreeting){
    const returning=history.some(message=>message.role==='assistant');
    // Return the customer's own salutation first, as a person would.
    const salutation=/^السلام عليكم/.test(normalized)?'وعليكم السلام ورحمة الله'
      :/^صباح (?:الخير|النور|الفل)/.test(normalized)?'صباح النور'
      :/^مساء (?:الخير|النور|الفل)/.test(normalized)?'مساء النور'
      :/^good morning/.test(normalized)?'Good morning':/^good afternoon/.test(normalized)?'Good afternoon':/^good evening/.test(normalized)?'Good evening':'';
    const welcome=returning
      ? ar?`${salutation?`${salutation}، `:''}أهلًا بعودتك إلى IRAM ✨`:salutation?`${salutation}, and welcome back to IRAM ✨`:'Welcome back to IRAM ✨'
      : ar?`${salutation?`${salutation}، `:''}أهلًا وسهلًا بك في IRAM ✨`:salutation?`${salutation}, and welcome to IRAM ✨`:'Welcome to IRAM ✨';
    return {action:'clarify',reason:'social_greeting',sources:[],text:returning
      ? ar?`${welcome}\n\nكيف يمكنني مساعدتك اليوم؟`:`${welcome}\n\nHow may I help today?`
      : ar?`${welcome}\n\nيسعدني مساعدتك في أي استفسار عن المجوهرات، ومنتجات BTC والسبائك، والفروع، والصيانة، والاستبدال والاسترجاع.\n\nكيف يمكنني مساعدتك اليوم؟`:`${welcome}\n\nI’m here to help with jewelry, BTC and bullion, branches, maintenance, exchanges and returns.\n\nHow may I help today?`};
  }
  if (isThanks) return { action: 'clarify', reason: 'social_thanks', sources: [],
    text: ar ? 'على الرحب والسعة.\n\nيسعدني مساعدتك في أي استفسار آخر يخص IRAM.' : 'You’re welcome.\n\nI’ll be pleased to assist with any other IRAM enquiry.' };
  return null;
}
