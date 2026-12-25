import type {MessageContext} from '../messaging/types';
import {normalizeIntent} from './branch-scope';
import {withoutNegatedProducts} from './branch-dialogue';
import {customerLanguage} from './language';
import {isProductDifferenceFollowUp} from './product-explanation';

export function isShortAcceptance(text:string){
  return /^(?:yes|yeah|yep|sure|please|send(?: it| them)?|go ahead|where|اه|ايوه|نعم|تمام|طبعا|ياريت|يا ريت|ماشي|ابعت|ابعث|فين)[.!؟? ]*$/.test(normalizeIntent(text).trim());
}
export const productPrompt=(text:string)=>{
  const normalized=normalizeIntent(text);
  return /(?:\bjewel(?:ry|lery)\b|مجوهرات).{0,100}(?:\bbtc\b|\bbullion\b|سبائك)|(?:\bbtc\b|\bbullion\b|سبائك).{0,100}(?:\bjewel(?:ry|lery)\b|مجوهرات)/.test(normalized);
};
function selectedProduct(text:string):'jewelry'|'btc'|null {
  const normalized=withoutNegatedProducts(text);
  const jewelry=/\bjewel(?:ry|lery)\b|\bdiamonds?\b|مجوهرات|الماس/.test(normalized);
  const btc=/\bbtc\b|\bbullion\b|\bgold bars?\b|سبائك|سبيكه/.test(normalized);
  if(jewelry===btc)return null;
  return jewelry?'jewelry':'btc';
}
const productTokens=new Set(['jewelry','jewellery','diamond','diamonds','btc','bullion','product','products','مجوهرات','المجوهرات','الماس','الالماس','سبائك','السبائك','سبيكه','السبيكه','منتجات']);
const choiceFiller=new Set(['no','nope','لا','لأ','i','m','am','want','need','looking','for','the','a','please','just','only','yes','yeah','interested','in','ok','okay','sure','branch','branches','store','stores',
  'عايز','عاوز','عايزه','عاوزه','محتاج','محتاجه','ابحث','بدور','علي','عن','بس','فقط','لو','سمحت','فضلك','من','طبعا','اكيد','ايوه','اه','نعم','يعني','انا','تمام','ماشي','فرع','فروع','الفروع','و']);
/**
 * A reply that is nothing but a product choice ("jewelry", "عايز سبائك بس").
 * A message that also carries its own request (a place, "nearest", a
 * question) is a new request, even when it names a product.
 */
export function bareProductChoice(text:string):'jewelry'|'btc'|null {
  const product=selectedProduct(text);if(!product)return null;
  const tokens=withoutNegatedProducts(text).replace(/\bgold bars?\b/g,' btc ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return tokens.every(token=>productTokens.has(token)||choiceFiller.has(token))?product:null;
}
export function isProductChoiceContinuation(context:MessageContext){
  const previous=[...(context.history??[])].reverse().find(message=>message.role==='assistant')?.content??'';
  return productPrompt(previous)&&bareProductChoice(context.text??'')!==null;
}
/** Resolve the last offer before retrieval; keep original history as untrusted context. */
export function resolveContinuation(context:MessageContext):MessageContext {
  const previous=[...(context.history??[])].reverse().find(m=>m.role==='assistant')?.content??'';
  if(productPrompt(previous)&&isProductDifferenceFollowUp(context)){
    const ar=customerLanguage(context)==='ar';
    return {...context,text:ar?'ما الفرق بين المجوهرات ومنتجات BTC؟':'What is the difference between jewelry and BTC products?'};
  }
  const product=productPrompt(previous)?bareProductChoice(context.text??''):null;
  if(product){
    const ar=customerLanguage(context)==='ar';
    return {...context,text:product==='jewelry'?(ar?'مجوهرات':'jewelry'):'BTC'};
  }
  if(!isShortAcceptance(context.text??''))return context;
  const t=normalizeIntent(previous),ar=customerLanguage(context)==='ar';
  if(/(?:روابط|اللينك|لينكات|\blinks?\b)/.test(t)&&/(?:اونلاين|اون لاين|انترنت|موقع|online|website|social)/.test(t))
    return {...context,text:ar?'ابعت روابط الشراء أونلاين والموقع الرسمي.':'Send the online shopping and official website links.'};
  if(/(?:فرع|فروع|\bbranch(?:es)?\b)/.test(t)&&/(?:تحب|تحتاج|مساعده|اقرب|هل|would you|do you|can i|want|need|like)/.test(t))
    return {...context,text:ar?'عايز أعرف الفروع.':'I would like to know the branches.'};
  return context;
}

export type HistoryRow={body:string|null;direction:string;occurred_at?:string;created_at?:string};
/** Preserve a contiguous recent window. Never skip a large assistant turn and keep stale older turns. */
export function boundedHistory(rows:HistoryRow[],maxBytes=9000):NonNullable<MessageContext['history']>{
  const result:NonNullable<MessageContext['history']>=[];let bytes=0;
  for(const row of rows){
    if(!row.body?.trim())continue;
    const size=Buffer.byteLength(row.body,'utf8');
    if(bytes+size>maxBytes)break;
    result.push({role:row.direction==='inbound'?'user':'assistant',content:row.body});bytes+=size;
  }
  return result.reverse();
}

/** A context reset hides prior turns from AI without deleting the visible transcript. */
export function boundedHistorySince(rows:HistoryRow[],resetAt:string|null,maxBytes=9000):NonNullable<MessageContext['history']>{
  if(!resetAt)return boundedHistory(rows,maxBytes);
  const boundary=Date.parse(resetAt);
  if(!Number.isFinite(boundary))return [];
  return boundedHistory(rows.filter(row=>!!row.occurred_at&&Date.parse(row.occurred_at)>boundary),maxBytes);
}
