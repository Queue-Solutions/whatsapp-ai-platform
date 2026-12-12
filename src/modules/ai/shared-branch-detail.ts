import type {AgentDecision,KnowledgeSource} from './contracts';
import type {MessageContext} from '../messaging/types';
import {branchName} from './branch-names';
import {branchData,orderedBranchSources,sourceRef,branchReplyArabic} from './branch-dialogue';
import {btcCatalog,btcBranchRecords} from './btc-branches';
import {arabicSchedule} from './language';

type Service='btc'|'maintenance'|'jewelry'|null;
interface Row {source:KnowledgeSource;value:Record<string,unknown>;detail:string}

const text=(value:unknown)=>typeof value==='string'?value.replace(/\s+/g,' ').trim():'';
const sameDetail=(value:string)=>value.toLowerCase().replace(/[\s.،,]+/g,' ').trim();

/** Every branch offering the service, with the requested detail for that service. */
function serviceRows(sources:KnowledgeSource[],service:Service,detail:'hours'|'phone'):Row[]|null {
  if(service==='btc'){
    const catalog=btcCatalog(sources);if(!catalog?.entries.length)return null;
    const rows:Row[]=[];
    for(const entry of catalog.entries){
      const records=btcBranchRecords(entry,sources);if(records.length!==1)return null;
      const value=branchData(records[0]) as Record<string,unknown>|null;if(!value)return null;
      const hours=entry.hours??catalog.hours.map(line=>line.replace(/^(?:BTC\s+)?(?:working\s+)?hours\s*:\s*/i,'')).join(' ');
      rows.push({source:records[0],value,detail:detail==='hours'?text(hours):text(entry.phone)});
    }
    return orderedRows(rows);
  }
  const records=sources.filter(source=>branchData(source));
  const rows=records.flatMap(source=>{
    const value=branchData(source) as Record<string,unknown>;
    if(service==='maintenance'){
      if(value.maintenanceEnabled!==true)return [];
      return [{source,value,detail:detail==='hours'?text(value.maintenanceHours):''}];
    }
    const exceptions=text(value.exceptions);
    return [{source,value,detail:detail==='hours'?[text(value.hours),exceptions].filter(Boolean).join(' — '):text(value.phone)}];
  });
  return orderedRows(rows);
}
function orderedRows(rows:Row[]){
  const order=orderedBranchSources(rows.map(row=>row.source));
  return order.map(source=>rows.find(row=>row.source===source)!);
}
function names(rows:Row[],ar:boolean){
  const list=rows.map(row=>branchName(row.value as {name?:string;nameAr?:string},ar));
  return list.length<2?list[0]??'':ar?`${list.slice(0,-1).join('، ')} و${list.at(-1)}`:`${list.slice(0,-1).join(', ')} and ${list.at(-1)}`;
}

/**
 * A service-wide question ("what are the BTC hours?", "what time do you
 * open?") names no branch. When every branch that offers the service shares
 * the detail, that shared value is the answer. When a few groups differ, the
 * reply lists each group with its branches. Only genuinely branch-specific
 * details (many different values, or an address) still need the branch name.
 */
export function sharedBranchDetailReply(context:MessageContext,sources:KnowledgeSource[],detail:string,service:Service):AgentDecision|null {
  if(detail!=='hours'&&detail!=='phone')return null;
  const rows=serviceRows(sources,service,detail);
  if(!rows?.length||rows.some(row=>!row.detail))return null;
  const groups=[...rows.reduce((map,row)=>{
    const key=sameDetail(row.detail);map.set(key,[...(map.get(key)??[]),row]);return map;
  },new Map<string,Row[]>()).values()];
  if(groups.length>(detail==='hours'?3:1))return null;
  const ar=branchReplyArabic(context);
  const shown=(value:string)=>detail==='hours'&&ar?arabicSchedule(value):value;
  const label=detail==='hours'
    ?service==='btc'?(ar?'مواعيد خدمة منتجات BTC':'BTC service hours'):service==='maintenance'?(ar?'مواعيد خدمة الصيانة':'Maintenance service hours'):(ar?'مواعيد العمل':'Opening hours')
    :service==='btc'?(ar?'رقم خدمة منتجات BTC':'BTC service phone'):service==='maintenance'?(ar?'رقم خدمة الصيانة':'Maintenance service phone'):(ar?'رقم التواصل':'Phone');
  const where=service==='btc'||service==='maintenance'
    ?(ar?'في كل الفروع اللي بتقدم الخدمة':'at every branch that offers this service')
    :(ar?'في كل فروعنا':'at all our branches');
  const closing=ar?'لو حابب عنوان فرع معين أو أقرب فرع ليك، اكتب اسمه أو منطقتك.':'For a specific branch’s address, or the branch closest to you, send its name or your area.';
  let body:string;
  if(groups.length===1){
    body=ar?`${label} ${where}:\n${shown(groups[0][0].detail)}`:`${label} ${where}:\n${shown(groups[0][0].detail)}`;
  }else{
    // The largest group is "all other branches" when it clearly dominates.
    const sorted=[...groups].sort((a,b)=>a.length-b.length);
    const largest=sorted.at(-1)!,others=rows.length-largest.length;
    const lines=sorted.map(group=>{
      const who=group===largest&&largest.length>others?(ar?'باقي الفروع':'All other branches'):names(group,ar);
      return `• ${who}: ${shown(group[0].detail)}`;
    });
    body=[ar?`${label} بتختلف حسب الفرع:`:`${label} differ by branch:`,...lines].join('\n');
  }
  return {action:'answer',reason:'approved_knowledge',text:[body,closing].join('\n\n'),
    sources:[...new Map(rows.map(row=>[row.source.id,sourceRef(row.source)])).values()]};
}
