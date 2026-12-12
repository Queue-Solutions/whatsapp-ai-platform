import type {MessageContext} from '../messaging/types';

const normalize=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[إأآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/سبايك/g,'سبائك');

const btc=/\bbtc\b|\bbullion\b|\bgold (?:bars?|coins?)\b|سبائك|سبيكه/;
const jewelry=/\bjewel(?:ry|lery)\b|مجوهرات|مشغولات|الماس/;
const explanation=/\b(?:what (?:is|does)|what's|meaning of|mean|define|explain|difference|different|compare|versus|vs\.?)\b|(?:يعني ايه|يعني ماذا|ما معني|ما معنى|ايه هو|ايه هي|ما هو|ما هي|الفرق|فرق|اشرح)/;

/** A product explanation is informational, not a request for links or a branch directory. */
export function isProductExplanationRequest(text:string):boolean {
  const normalized=normalize(text);
  if(!btc.test(normalized))return false;
  // A definition asks about the product itself ("what is BTC?", "يعني ايه
  // BTC؟"). A question word followed by another subject ("ايه فروع ال BTC؟" =
  // which BTC branches, "what are the BTC hours?") is a branch or service
  // question and must reach the classifier.
  const subject=String.raw`(?:the\s+|a\s+|your\s+|ال\s*)?(?:btc|bullion)(?:\s+(?:products?|service|منتجات))?`;
  const end=String.raw`\s*(?:ده|دي|دا|exactly|again)?\s*[.!?؟،,]*\s*$`;
  const definition=new RegExp(String.raw`(?:^|\s)(?:what(?:'s|\s+is|\s+are)|meaning\s+of|define|explain)\s+${subject}${end}`).test(normalized)
    ||new RegExp(String.raw`(?:^|\s)what\s+does\s+${subject}\s+(?:mean|stand\s+for)${end}`).test(normalized)
    ||new RegExp(String.raw`(?:^|\s)(?:يعني\s+ايه|يعني\s+ماذا|ما\s+معني|ما\s+معنى|ايه|ما\s+هو|ما\s+هي|ما\s+هي\s+منتجات|اشرح(?:\s+لي)?)(?:\s+(?:هو|هي|هما|منتجات))?\s+${subject}${end}`).test(normalized)
    ||new RegExp(String.raw`(?:^|\s)${subject}\s*(?:ده|دي|دا)?\s*(?:يعني(?:\s+ايه)?|معناها?\s+ايه|معني|معنى|\b(?:means?|meaning)\b)${end}`).test(normalized);
  return definition||(jewelry.test(normalized)&&explanation.test(normalized));
}

export function isProductDifferenceFollowUp(context:MessageContext):boolean {
  if(isProductExplanationRequest(context.text??''))return true;
  const current=normalize(context.text??'').trim();
  if(!/^(?:what(?:'s| is) the difference|difference|how are they different|ايه الفرق|ما الفرق|الفرق ايه|فرق ايه)[.!،,؟? ]*$/.test(current))return false;
  const previous=[...(context.history??[])].reverse().find(message=>message.role==='assistant')?.content??'';
  const normalized=normalize(previous);
  return btc.test(normalized)&&jewelry.test(normalized);
}
