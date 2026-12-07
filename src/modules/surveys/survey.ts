/**
 * Customer satisfaction survey: one WhatsApp list message with a 1-5 rating.
 * Each option's id carries the survey id and the score, so the customer's tap
 * comes back through the webhook as a structured answer. The database checks
 * that the answering customer is the one surveyed.
 */
export type SurveyLanguage='ar'|'en';
export interface SurveyList {button:string;section:string;rows:Array<{id:string;title:string}>}

const content={
  ar:{
    body:'شكرًا لتواصلك مع IRAM ✨\n\nإزاي تقيّم تجربتك معانا؟ اختار تقييمك من القائمة.',
    button:'قيّم تجربتك',section:'تقييمك',
    titles:{5:'⭐⭐⭐⭐⭐ ممتاز',4:'⭐⭐⭐⭐ جيد جدًا',3:'⭐⭐⭐ جيد',2:'⭐⭐ مقبول',1:'⭐ سيئ'},
  },
  en:{
    body:'Thank you for contacting IRAM ✨\n\nHow would you rate your experience with us? Choose your rating from the list.',
    button:'Rate your experience',section:'Your rating',
    titles:{5:'⭐⭐⭐⭐⭐ Excellent',4:'⭐⭐⭐⭐ Very good',3:'⭐⭐⭐ Good',2:'⭐⭐ Fair',1:'⭐ Poor'},
  },
} as const;
const SCORES=[5,4,3,2,1] as const;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const surveyBody=(language:SurveyLanguage)=>content[language].body;

/** The list for one survey, best rating first. */
export function surveyList(surveyId:string,language:SurveyLanguage):SurveyList {
  if(!uuid.test(surveyId))throw new Error('Invalid survey id');
  const c=content[language];
  return {button:c.button,section:c.section,rows:SCORES.map(score=>({id:`survey:${surveyId.toLowerCase()}:${score}`,title:c.titles[score]}))};
}

/** The survey and score behind a tapped option, or null for anything else. */
export function parseSurveyReply(id:string|undefined|null):{surveyId:string;score:number}|null {
  const match=id?.match(/^survey:([0-9a-f-]{36}):([1-5])$/i);
  return match&&uuid.test(match[1])?{surveyId:match[1].toLowerCase(),score:Number(match[2])}:null;
}

/** A short, warm thank-you that fits the rating. */
export function surveyThanks(score:number,language:SurveyLanguage){
  if(language==='ar'){
    if(score>=4)return 'شكرًا جدًا على تقييمك! 🙏 يسعدنا إن تجربتك كانت حلوة، ومستنيينك دايمًا.';
    if(score===3)return 'شكرًا على تقييمك! 🙏 هنشتغل علشان تجربتك الجاية تكون أحسن.';
    return 'شكرًا على تقييمك، وآسفين إن تجربتك ماكانتش على قد توقعاتك. فريقنا هيراجع ملاحظتك، ولو حابب تحكيلنا إيه اللي حصل اكتبلنا هنا.';
  }
  if(score>=4)return 'Thank you so much for your rating! 🙏 We’re glad you had a great experience, and we look forward to seeing you again.';
  if(score===3)return 'Thank you for your rating! 🙏 We’ll work to make your next experience even better.';
  return 'Thank you for your rating, and we’re sorry your experience fell short. Our team will review it. If you’d like to tell us what went wrong, just write to us here.';
}

/** The survey language: the customer's latest message, Arabic when unclear. */
export function surveyLanguage(latestCustomerText:string|null|undefined):SurveyLanguage {
  const text=latestCustomerText??'';
  const arabic=(text.match(/\p{Script=Arabic}/gu)??[]).length,latin=(text.match(/[A-Za-z]/g)??[]).length;
  return latin>arabic?'en':'ar';
}
