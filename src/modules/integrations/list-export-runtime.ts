import 'server-only';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createAdminClient} from '@/lib/supabase/client';
import {readPilotConnection} from '@/config/whatsapp-connections';
import {exportListRows,MicrosoftListExporter,readMicrosoftListConfig,type ListExportRepository,type ListExportRow} from './microsoft-list';

export class SupabaseListExportRepository implements ListExportRepository {
  constructor(private db:SupabaseClient){}
  async claim(tenantId:string){
    const {data,error}=await this.db.rpc('claim_list_export',{p_tenant:tenantId});
    if(error)throw new Error('List export claim failed');
    return ((data as ListExportRow[]|null)??[])[0]??null;
  }
  async finish(row:ListExportRow,state:'sent'|'retry'|'failed'|'needs_review',itemId:string|null,errorCode:string|null){
    const {error}=await this.db.rpc('finish_list_export',{p_id:row.id,p_lease:row.lease_token,p_state:state,p_item:itemId,p_error:errorCode});
    if(error)throw new Error('List export settlement failed');
  }
}

// One exporter per server instance keeps its Microsoft token and column map warm.
let cached:{key:string;exporter:MicrosoftListExporter}|null=null;
/** Export due list rows for the pilot business. Off unless configured. */
export async function runListExports(){
  const config=readMicrosoftListConfig();
  const pilot=readPilotConnection();
  if(!config||!pilot?.tenantId)return [];
  const key=`${config.clientId}:${config.siteId}:${config.listId}`;
  if(cached?.key!==key)cached={key,exporter:new MicrosoftListExporter(config)};
  return exportListRows({tenantId:pilot.tenantId,repository:new SupabaseListExportRepository(createAdminClient()),exporter:cached.exporter});
}
