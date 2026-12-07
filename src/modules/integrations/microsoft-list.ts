import {z} from 'zod';

/**
 * Adds queued customer requests to the business's Microsoft List through
 * Microsoft Graph (app-only sign-in, scoped by the business's admin to this one
 * list). Columns are found by their display names, so a list made in the
 * Microsoft Lists app (whose internal names look like "field_1") works too.
 * Nothing here logs customer details, tokens or Graph response bodies.
 */
export const LIST_COLUMNS={name:'Customer Name',mobile:'Mobile',date:'Request Date',details:'Request Details'} as const;
export type ListExportKind='callback'|'complaint'|'unanswered_question'|'job_application';
export interface ListExportRow {
  id:string;tenant_id:string;lease_token:string;kind:ListExportKind;customer_name:string;mobile:string;details:string;requested_at:string;
}
export interface MicrosoftListConfig {entraTenantId:string;clientId:string;clientSecret:string;siteId:string;listId:string}

const guid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const configSchema=z.object({
  MICROSOFT_ENTRA_TENANT_ID:guid,
  MICROSOFT_GRAPH_CLIENT_ID:guid,
  MICROSOFT_GRAPH_CLIENT_SECRET:z.string().min(16).max(200),
  // Graph site id: "host,site-collection-guid,web-guid".
  MICROSOFT_LIST_SITE_ID:z.string().regex(/^[a-z0-9.-]+\.sharepoint\.com,[0-9a-f-]{36},[0-9a-f-]{36}$/i),
  MICROSOFT_LIST_ID:guid,
});
/** Off unless MICROSOFT_LIST_ENABLED is "true". Errors name the variables, never their values. */
export function readMicrosoftListConfig(source:Record<string,string|undefined>=process.env):MicrosoftListConfig|null {
  if(source.MICROSOFT_LIST_ENABLED!=='true')return null;
  const result=configSchema.safeParse(source);
  if(!result.success)throw new Error(`Invalid configuration: ${[...new Set(result.error.issues.map(issue=>String(issue.path[0])))].join(', ')}`);
  const c=result.data;
  return {entraTenantId:c.MICROSOFT_ENTRA_TENANT_ID,clientId:c.MICROSOFT_GRAPH_CLIENT_ID,clientSecret:c.MICROSOFT_GRAPH_CLIENT_SECRET,siteId:c.MICROSOFT_LIST_SITE_ID,listId:c.MICROSOFT_LIST_ID};
}

/** retry: nothing was written. needs_review: it may have been written. failed: it will not work as sent. */
export class ListExportError extends Error {
  constructor(public readonly outcome:'retry'|'failed'|'needs_review',public readonly code:string){super(code);}
}

const titles:Record<ListExportKind,string>={callback:'Callback request',complaint:'Complaint',unanswered_question:'Unanswered question',job_application:'Job application'};
/** Egyptian mobiles in the local form staff dial (01XXXXXXXXX); others in international form. */
export function listMobile(digits:string){return /^201[0125]\d{8}$/.test(digits)?`0${digits.slice(2)}`:`+${digits}`;}
/** The row exactly as it will appear in the list, keyed by column display name. */
export function listRow(row:ListExportRow){
  return {Title:titles[row.kind],[LIST_COLUMNS.name]:row.customer_name,[LIST_COLUMNS.mobile]:listMobile(row.mobile),
    [LIST_COLUMNS.date]:new Date(row.requested_at).toISOString(),[LIST_COLUMNS.details]:row.details.trim()||titles[row.kind]};
}

export class MicrosoftListExporter {
  private token:{value:string;expires:number}|null=null;
  private columns:Map<string,string>|null=null;
  constructor(private config:MicrosoftListConfig,private request:typeof fetch=fetch,private now:()=>number=Date.now){}

  private async call(url:string,init:RequestInit,timeoutMs=8000){
    return this.request(url,{...init,redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
  }
  private async accessToken(){
    if(this.token&&this.token.expires>this.now())return this.token.value;
    let response:Response;
    try{
      response=await this.call(`https://login.microsoftonline.com/${this.config.entraTenantId}/oauth2/v2.0/token`,{method:'POST',
        body:new URLSearchParams({client_id:this.config.clientId,client_secret:this.config.clientSecret,scope:'https://graph.microsoft.com/.default',grant_type:'client_credentials'})});
    }catch{throw new ListExportError('retry','graph_token_unreachable');}
    if(!response.ok)throw new ListExportError('retry',`graph_token_http_${response.status}`);
    try{
      const data=await response.json();
      if(typeof data.access_token!=='string'||!data.access_token)throw new Error();
      // Renew five minutes early.
      this.token={value:data.access_token,expires:this.now()+Math.max(60,Number(data.expires_in)||3600)*1000-300000};
      return this.token.value;
    }catch{throw new ListExportError('retry','graph_token_invalid');}
  }
  private base(){return `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(this.config.siteId)}/lists/${encodeURIComponent(this.config.listId)}`;}
  /** Display name -> internal column name, read once per process. */
  private async columnNames(token:string){
    if(this.columns)return this.columns;
    let response:Response;
    try{response=await this.call(`${this.base()}/columns?$select=name,displayName`,{headers:{Authorization:`Bearer ${token}`}});}
    catch{throw new ListExportError('retry','graph_columns_unreachable');}
    if(!response.ok)throw new ListExportError('retry',`graph_columns_http_${response.status}`);
    let found:Map<string,string>;
    try{
      const data=await response.json() as {value?:Array<{name?:unknown;displayName?:unknown}>};
      found=new Map((data.value??[]).flatMap(c=>typeof c.name==='string'&&typeof c.displayName==='string'?[[c.displayName.trim().toLowerCase(),c.name] as [string,string]]:[]));
    }catch{throw new ListExportError('retry','graph_columns_invalid');}
    const missing=Object.values(LIST_COLUMNS).filter(name=>!found.has(name.toLowerCase()));
    if(missing.length)throw new ListExportError('retry',`list_column_missing_${missing.map(name=>name.replace(/\W+/g,'_').toLowerCase()).join('+')}`);
    this.columns=found;return found;
  }
  /** Add one row and return its list item id. */
  async add(row:ListExportRow):Promise<string>{
    const token=await this.accessToken();
    const columns=await this.columnNames(token);
    const fields=Object.fromEntries(Object.entries(listRow(row)).map(([display,value])=>[display==='Title'?'Title':columns.get(display.toLowerCase())!,value]));
    let response:Response;
    try{
      response=await this.call(`${this.base()}/items`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({fields})},10000);
    }catch{throw new ListExportError('needs_review','graph_outcome_unknown');}
    if(response.status===401){this.token=null;throw new ListExportError('retry','graph_items_http_401');}
    // Throttling, missing access and a missing list write nothing and may be fixed by waiting or by the admin.
    if([403,404,429].includes(response.status))throw new ListExportError('retry',`graph_items_http_${response.status}`);
    if(response.status>=500)throw new ListExportError('needs_review',`graph_items_http_${response.status}`);
    if(!response.ok){
      // A changed column (renamed or a new type) is re-read on the next attempt.
      this.columns=null;
      throw new ListExportError(response.status===400?'retry':'failed',`graph_items_http_${response.status}`);
    }
    try{
      const data=await response.json();
      if(typeof data.id!=='string'||!/^\d{1,20}$/.test(data.id))throw new Error();
      return data.id;
    }catch{throw new ListExportError('needs_review','graph_response_unknown');}
  }
}

export interface ListExportRepository {
  claim(tenantId:string):Promise<ListExportRow|null>;
  finish(row:ListExportRow,state:'sent'|'retry'|'failed'|'needs_review',itemId:string|null,error:string|null):Promise<void>;
}
/** Export up to `limit` due rows for one tenant. Each row is settled before the next is claimed. */
export async function exportListRows(deps:{tenantId:string;repository:ListExportRepository;exporter:Pick<MicrosoftListExporter,'add'>},limit=3,budgetMs=20000,now:()=>number=Date.now){
  const started=now(),results:string[]=[];
  for(let index=0;index<limit&&now()-started<budgetMs;index++){
    const row=await deps.repository.claim(deps.tenantId);
    if(!row)break;
    if(row.tenant_id!==deps.tenantId){await deps.repository.finish(row,'failed',null,'tenant_mismatch');results.push('failed');continue;}
    try{
      const item=await deps.exporter.add(row);
      await deps.repository.finish(row,'sent',item,null);results.push('sent');
    }catch(error){
      const known=error instanceof ListExportError?error:new ListExportError('needs_review','export_unknown_error');
      await deps.repository.finish(row,known.outcome,null,known.code);results.push(known.outcome);
    }
  }
  return results;
}
