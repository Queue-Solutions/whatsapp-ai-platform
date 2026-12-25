import type {MessageContext} from '../messaging/types';

/**
 * Choose the dominant script of one text, never the source documents.
 * Brand codes, URLs and e-mail addresses are ignored, and Arabic letters are
 * weighted double: Egyptian customers routinely mix Latin branch or brand
 * names (“عاوز IRAM Arkan”) into otherwise Arabic sentences.
 */
export function replyLanguage(text: string): 'en'|'ar' {
  const cleaned=text.replace(/https?:\/\/\S+|\S+@\S+|\b[A-Z0-9]{2,}\b/g,' ');
  const ar = (cleaned.match(/[ء-ي٠-٩]/g) ?? []).length;
  const latin = (cleaned.match(/[a-z]/gi) ?? []).length;
  return ar > 0 && ar * 2 >= latin ? 'ar' : 'en';
}

const hasLanguageEvidence=(text:string)=>/[ء-ي٠-٩]|[a-z]{2,}/i.test(text.replace(/^geo:\S+$/,''));
// Names and service terms that Arabic-speaking customers also type in Latin letters.
const sharedLatinTerms=/\b(?:btc|bullion|gold|jewel(?:ry|lery)|diamonds?|solitaire|tennis|bracelet|ring|coins?|bars?|maintenance|technical care|repair|workshop|location|whatsapp|instagram|insta|facebook|online|website|visa|ok|okay|iram|tjh|korba|zia|nox|arkan|mivida|city stars?|maadi|alex(?:andria)?|mansoura|kawthar|senzo|kempinski|mall|branch)\b/gi;
/** A short message made only of such terms ("btc", "technical care") does not show which language to answer in. */
const isLanguageNeutral=(text:string)=>!/[ء-ي]/.test(text)&&text.trim().split(/\s+/).length<=3&&!/[a-z]{2,}/i.test(text.replace(sharedLatinTerms,' '));

/**
 * The customer's conversation language. The strategy pins this once from the
 * customer's own wording, so internal rewrites (classifier queries that add
 * Latin branch names) can never switch an Arabic conversation to English.
 * A digits-only reply, location pin or media message inherits the language of
 * the customer's most recent worded message, and so does a short reply made only
 * of product or service terms ("btc", "technical care").
 */
export function customerLanguage(context:Pick<MessageContext,'text'|'history'>&{language?:'ar'|'en'}):'ar'|'en' {
  if(context.language)return context.language;
  const turns=[context.text??'',...[...(context.history??[])].reverse().filter(message=>message.role==='user').map(message=>message.content)];
  const worded=turns.find(text=>hasLanguageEvidence(text)&&!isLanguageNeutral(text))??turns.find(hasLanguageEvidence);
  if(worded!==undefined)return replyLanguage(worded);
  const assistant=[...(context.history??[])].reverse().find(message=>message.role==='assistant'&&hasLanguageEvidence(message.content));
  return replyLanguage(assistant?.content??context.text??'');
}

/** Pin the conversation language before any rewrite of the customer's text. */
export function withCustomerLanguage<T extends MessageContext>(context:T):T {
  return context.language?context:{...context,language:customerLanguage(context)};
}

/**
 * Present an approved English schedule in Arabic by fixed word mapping only.
 * Times and days come verbatim from the record; if any English word would
 * remain, the original approved text is returned unchanged.
 */
export function arabicSchedule(value:string):string {
  const day=(name:string)=>({sat:'السبت',sun:'الأحد',mon:'الاثنين',tue:'الثلاثاء',wed:'الأربعاء',thu:'الخميس',fri:'الجمعة'} as Record<string,string>)[name.slice(0,3).toLowerCase()];
  const days=String.raw`\b(?:saturday|sunday|monday|tuesday|wednesday|thursday|friday|sat|sun|mon|tues?|wed|thu(?:rs?)?|fri)\b\.?`;
  const translated=value.trim()
    .replace(/\b(?:daily|every\s*day)(?:\s+from)?\b/gi,match=>/from/i.test(match)?'يوميًا من':'يوميًا')
    .replace(/,?\s*except\s+(\w+)\s*\(weekly day off\)/gi,(_,name:string)=>`، ما عدا يوم ${day(name)??name} (إجازة أسبوعية)`)
    .replace(/,?\s*(?:and|except)\s+friday from\b/gi,(match)=>/except/i.test(match)?'، ما عدا الجمعة من':'، والجمعة من')
    .replace(/\s*\|\s*/g,'، ')
    // A day range: "Saturday to Thursday", "Sat - Thu", "from Sat until Thu".
    .replace(new RegExp(String.raw`(?:\bfrom\s+)?(${days})\s*(?:to|until|till|-|–|—)\s*(${days})`,'gi'),(_,first:string,last:string)=>`من ${day(first)} إلى ${day(last)}`)
    .replace(new RegExp(days,'gi'),name=>day(name)??name)
    .replace(/\b(?:closed|off)\b/gi,'مغلق').replace(/\(?\bweekly day off\b\)?/gi,'(إجازة أسبوعية)').replace(/\bday off\b/gi,'إجازة')
    .replace(/\bexcept\b/gi,'ما عدا').replace(/\band\s+/gi,'و').replace(/\b24\s*hours\b/gi,'24 ساعة').replace(/\bopen\b/gi,'مفتوح')
    .replace(/\bnoon\b/gi,'12 ظهرًا').replace(/\bmidnight\b/gi,'12 منتصف الليل')
    .replace(/\bfrom\b/gi,'من').replace(/\b(?:to|until|till)\b/gi,'إلى')
    .replace(/\b(12(?::\d\d)?)\s*(?:PM|p\.m\.)/gi,'$1 ظهرًا').replace(/(\d)\s*(?:PM|p\.m\.)/gi,'$1 مساءً').replace(/(\d)\s*(?:AM|a\.m\.)/gi,'$1 صباحًا')
    .replace(/\s*[–—]\s*|\s+-\s+/g,' إلى ').replace(/(\d)\s*-\s*(\d)/g,'$1 إلى $2').replace(/;/g,'؛')
    .replace(/,/g,'،').replace(/\s{2,}/g,' ').replace(/\s+([،.:])/g,'$1').replace(/،\s*،/g,'،').replace(/^،\s*/,'').trim();
  return /[a-z]{2,}/i.test(translated)?value.trim():translated;
}
