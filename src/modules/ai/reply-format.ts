/** Customer-facing house style. Keep URLs intact apart from encoding forbidden punctuation. */
/** keepNameMarks: an intermediate pass keeps the branch-name markers for the final pass. */
export function formatReply(text:string,options:{keepNameMarks?:boolean}={}) {
  const urls:string[]=[],names:string[]=[];
  let value=text.replace(/https?:\/\/[^\s<>]+/g,url=>{urls.push(url.replace(/;/g,'%3B').replace(/؛/g,'%D8%9B'));return `\u0000${urls.length-1}\u0000`;});
  // Approved branch names (marked by branch-names.ts) are kept exactly as saved,
  // e.g. "ارم زيا" in Arabic, while the brand elsewhere is rendered as IRAM.
  value=value.replace(/\u2068([^\u2069]*)\u2069/g,(_,name:string)=>{names.push(name.replace(/[;؛]/g,'').replace(/\s+/g,' ').trim());return `\u0001${names.length-1}\u0001`;});
  value=value.replace(/[\u2066-\u2069]/g,'');
  value=value.replace(/(?<![\p{L}])(?:إيرام|ايرام|إرم|أرم|آرم|ارام|ارم)(?![\p{L}])/gu,'IRAM');
  value=value.replace(/\biram\b/gi,'IRAM');
  value=value.replace(/[;؛]+[ \t]*/g,'\n').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n')
    .replace(/[ \t]+(?=(?:[•●]|\d+[.)])\s)/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  value=value.replace(/\u0001(\d+)\u0001/g,(_,i)=>options.keepNameMarks?`\u2068${names[Number(i)]}\u2069`:names[Number(i)]);
  if(!options.keepNameMarks)value=rightToLeftLines(value);
  return value.replace(/\u0000(\d+)\u0000/g,(_,i)=>urls[Number(i)]);
}
/**
 * WhatsApp lays out each line by its first letter. An Arabic line whose first
 * letter is Latin (a brand such as "TJH" or "BTC", also after a list number)
 * would otherwise read left to right. An invisible right-to-left mark after
 * the list marker fixes the direction and leaves names and numbers intact.
 * A fully Latin list item follows the language of the text introducing it, so
 * bilingual messages keep their English part left to right.
 */
function rightToLeftLines(text:string){
  let arabicContext=false;
  return text.split('\n').map(line=>{
    const listItem=/^\s*(?:\d{1,2}[.)]|[•●-])\s/.test(line);
    if(!listItem&&/[A-Za-z\u0600-\u06ff]/.test(line))arabicContext=/[\u0600-\u06ff]/.test(line);
    return rightToLeftLine(line,arabicContext);
  }).join('\n');
}
function rightToLeftLine(line:string,arabicMessage:boolean){
  if(line.includes('\u200f'))return line;
  const marker=line.match(/^\s*(?:\d{1,2}[.)]|[•●-])?\s*/)?.[0]??'';
  if(!/[\u0600-\u06ff]/.test(line)&&!(arabicMessage&&/\S/.test(marker)))return line;
  const first=line.slice(marker.length).match(/[A-Za-z\u0600-\u06ff]/)?.[0];
  return first&&/[A-Za-z]/.test(first)?`${marker}\u200f${line.slice(marker.length)}`:line;
}
function restrainBrandEmojis(text:string){
  let used=false;
  return text.replace(/(?:[\u{1F000}-\u{1FAFF}]|[\u2764\u2728])\uFE0F?/gu,emoji=>{
    const normalized=emoji.replace(/\uFE0F/g,'');
    if(used||!['✨','💎','🤍'].includes(normalized))return '';
    used=true;return normalized;
  }).replace(/[ \t]{2,}/g,' ').replace(/ +\n/g,'\n');
}
/** Remove new-conversation pleasantries from ordinary mid-conversation business replies. */
export function formatBusinessReply(text:string) {
  return restrainBrandEmojis(formatReply(text)
    .replace(/^(?:(?:hi|hello|hey)(?: there)?|welcome to IRAM|thank(?:s| you) for (?:contacting|reaching out to) IRAM(?: Jewelry)?)[!,. 🤍💎✨]*(?:\n+|$)/i,'')
    .replace(/^(?:اهلا|أهلا|مرحب(?:ا|ًا))(?: بيك)?(?: في IRAM)?[!،,. 🤍💎✨]*(?:\n+|$)/u,'')
    .replace(/^شكر(?:ا|ًا) لتواصلك مع IRAM(?: Jewelry)?[!،,. 🤍💎✨]*(?:\n+|$)/u,'')
    .replace(/\n+(?:مع أطيب التحيات،?|Best regards,?)\n+IRAM(?: Jewelry)?[.!]*$/iu,'')
    .trim()).trim();
}
export function formatBranchReply(text:string, lines:string[] = []) {
  return lines.length ? `${text.trim()}\n\n${lines.map((line,index)=>`${lines.length>1?`${index+1}.`:'•'} ${line.replace(/\s+/g,' ').trim()}`).join('\n\n')}` : text;
}
