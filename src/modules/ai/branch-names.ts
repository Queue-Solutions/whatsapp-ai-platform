import type {KnowledgeSource} from './contracts';

/**
 * How a branch is named to the customer. Arabic conversations use the Arabic
 * name and area saved on the branch in the dashboard (for example
 * "ارم زيا - القاهرة الجديدة"); without them, the saved English values are used.
 *
 * An Arabic name is wrapped in a Unicode first-strong isolate. That keeps a
 * mixed name such as "TJH ميفيدا" in one direction inside an Arabic sentence,
 * and tells formatReply not to rewrite the brand inside an approved name (the
 * house style otherwise renders the brand as "IRAM"). formatReply removes the
 * markers before anything is sent.
 */
export const NAME_START='⁨',NAME_END='⁩';
type BranchNames={name?:string;city?:string;nameAr?:string;cityAr?:string};
const isolate=(text:string)=>`${NAME_START}${text}${NAME_END}`;

export function branchName(value:BranchNames|null|undefined,ar:boolean,fallback=''){
  const arabic=ar?value?.nameAr?.trim():'';
  return arabic?isolate(arabic):value?.name?.trim()||fallback;
}
export function branchArea(value:BranchNames|null|undefined,ar:boolean){
  const arabic=ar?value?.cityAr?.trim():'';
  return arabic?isolate(arabic):value?.city?.trim()||'';
}
/** "name - area" in Arabic, "name — area" in English. */
export function branchTitle(value:BranchNames|null|undefined,ar:boolean,fallback=''){
  const name=branchName(value,ar,fallback),area=branchArea(value,ar);
  return area?`${name}${ar?' - ':' — '}${area}`:name;
}
/** Separator before extra details on a branch line (distance, notes). */
export const branchSeparator=(ar:boolean)=>ar?' - ':' — ';

/**
 * Mark the approved Arabic branch names that model-written text contains, so
 * the house style keeps them exactly as saved.
 */
export function protectBranchNames(text:string,sources:KnowledgeSource[]){
  const names=[...new Set(sources.flatMap(source=>{
    try{const d=JSON.parse(source.content);return d.category==='branch'?[d.value?.nameAr,d.value?.cityAr]:[];}catch{return [];}
  }).filter((value):value is string=>typeof value==='string'&&value.trim().length>1).map(value=>value.trim()))].sort((a,b)=>b.length-a.length);
  if(!names.length)return text;
  const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=new RegExp(`${NAME_START}[^${NAME_END}]*${NAME_END}|(?<![\\p{L}\\p{N}])(?:${names.map(escape).join('|')})(?![\\p{L}\\p{N}])`,'gu');
  return text.replace(pattern,match=>match.startsWith(NAME_START)?match:isolate(match));
}
/** Remove the isolate markers, for text compared or parsed internally. */
export const plainNames=(text:string)=>text.replace(/[⁦-⁩‎‏]/g,'');
