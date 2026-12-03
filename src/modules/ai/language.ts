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

/**
 * The customer's conversation language. The strategy pins this once from the
 * customer's own wording, so internal rewrites (classifier queries that add
 * Latin branch names) can never switch an Arabic conversation to English.
 * A digits-only reply, location pin or media message inherits the language of
 * the customer's most recent worded message.
 */
export function customerLanguage(context:Pick<MessageContext,'text'|'history'>&{language?:'ar'|'en'}):'ar'|'en' {
  if(context.language)return context.language;
  const turns=[context.text??'',...[...(context.history??[])].reverse().filter(message=>message.role==='user').map(message=>message.content)];
  const worded=turns.find(hasLanguageEvidence);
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
  const translated=value.trim()
    .replace(/\bdaily from\b/gi,'يوميًا من')
    .replace(/\bsaturday to thursday\b/gi,'من السبت إلى الخميس')
    .replace(/,?\s*except sunday\s*\(weekly day off\)/gi,'، ما عدا يوم الأحد (إجازة أسبوعية)')
    .replace(/,?\s*(?:and|except)\s+friday from\b/gi,(match)=>/except/i.test(match)?'، ما عدا الجمعة من':'، والجمعة من')
    .replace(/\s*\|\s*friday\s*:/gi,'، الجمعة:')
    .replace(/\bfriday\b/gi,'الجمعة').replace(/\bsunday\b/gi,'الأحد').replace(/\bsaturday\b/gi,'السبت').replace(/\bthursday\b/gi,'الخميس')
    .replace(/\bfrom\b/gi,'من').replace(/\bto\b/gi,'إلى')
    .replace(/\b12:(\d\d)\s*PM\b/gi,'12:$1 ظهرًا').replace(/\bPM\b/gi,'مساءً').replace(/\bAM\b/gi,'صباحًا')
    .replace(/\s*[–—]\s*/g,' إلى ')
    .replace(/,/g,'،').replace(/\s{2,}/g,' ').replace(/\s+([،.])/g,'$1').replace(/،\s*،/g,'،').trim();
  return /[a-z]{2,}/i.test(translated)?value.trim():translated;
}
