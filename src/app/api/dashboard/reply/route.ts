import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/client';
import { readPilotConnection } from '@/config/whatsapp-connections';
import { manualReplyTarget, tagApprovedRecipient } from '@/modules/admin/manual-reply-target';
import { handleManualReply, type ManualReplyRepository } from '@/modules/admin/manual-reply';
import { ConfiguredMetaMessageSender } from '@/modules/whatsapp/sender';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export async function POST(request:Request){
  return handleManualReply(request,{
    authenticate:async token=>{
      const db=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_PUBLISHABLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
      const {data,error}=await db.auth.getUser(token);return error?null:data.user?.id??null;
    },
    services:()=>{
      const db=createAdminClient();
      const pilot=readPilotConnection();
      const connections=pilot?[pilot]:[];
      const repository:ManualReplyRepository={
        prepare:async(actor,input)=>{
          const {connection,allowed}=await manualReplyTarget(db,connections,input.conversationId);
          const {data,error}=await db.rpc('prepare_manual_reply',{p_actor:actor,p_conversation:input.conversationId,p_request:input.requestId,p_body:input.text,
            p_phone:connection.phoneNumberId,p_allowed:allowed});
          if(error||!data)throw new Error('Reply preparation failed');
          return tagApprovedRecipient(data);
        },
        finish:async(id,state,provider,errorCode)=>{
          const {error}=await db.rpc('finish_manual_reply',{p_request:id,p_state:state,p_provider:provider,p_error:errorCode});
          if(error)throw new Error('Reply settlement failed');
        },
      };
      return {repository,sender:new ConfiguredMetaMessageSender(connections,fetch,async(connection,reply)=>{
        const {data,error}=await db.rpc('is_allowed_whatsapp_identity',{p_phone:connection.phoneNumberId,p_identifier:reply.recipient,p_allowed:[]});
        return !error&&data===true;
      })};
    },
  });
}
