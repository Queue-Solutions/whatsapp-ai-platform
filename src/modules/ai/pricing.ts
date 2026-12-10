import type {MessageContext} from '../messaging/types';
import {normalizeIntent} from './branch-scope';

/** A direct question about a price or cost (not a billing complaint). */
export function directPriceQuestion(text:string){
  const value=normalizeIntent(text);
  if(/\b(?:wrong|incorrect|overcharged|charged twice|complaint)\b|(?:السعر غلط|حاسبتوني|اتحاسبت|خصمتوا|شكوي|شكوى)/.test(value))return false;
  return /\b(?:price|prices|pricing|cost|costs|how much)\b|(?:بكام|بكم|كام سعر|سعر|اسعار|الاسعار|تكلفه|بتتكلف|يتكلف)/.test(value)
    ||/(?<![\p{L}])(?:ب|و)?(?:ال)?تمن(?:ه|ها|هم)?(?![\p{L}])/u.test(value);
}

function asksWhy(text:string){
  return /^(?:why|why is that|how come|ليه|ليه كده|ليه كدا|لماذا)[.!،,؟? ]*$/i.test(normalizeIntent(text).trim());
}

/** An immediate "why?" right after the customer asked for a price. */
export function asksWhyNoPrice(context:MessageContext){
  if(!asksWhy(context.text??''))return false;
  const latest=[...(context.history??[])].reverse().find(message=>message.role==='user');
  return !!latest&&directPriceQuestion(latest.content);
}
