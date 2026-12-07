import { createClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/client';
import { readPilotConnection } from '@/config/whatsapp-connections';
import { manualReplyTarget, tagApprovedRecipient } from '@/modules/admin/manual-reply-target';
import { handleSurveySend, surveyRefusal, type SurveyRepository } from '@/modules/admin/survey-send';
import { surveyBody, surveyLanguage, surveyList } from '@/modules/surveys/survey';
import { ConfiguredMetaMessageSender } from '@/modules/whatsapp/sender';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
export async function POST(request:Request){
  return handleSurveySend(request,{
    authenticate:async token=>{
      const db=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_PUBLISHABLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
      const {data,error}=await db.auth.getUser(token);return error?null:data.user?.id??null;
    },
    services:()=>{
      const db=createAdminClient();
      const pilot=readPilotConnection();
      const connections=pilot?[pilot]:[];
      const repository:SurveyRepository={
        prepare:async(actor,input)=>{
          const {connection,allowed}=await manualReplyTarget(db,connections,input.conversationId);
          // The survey is written in the language of the customer's latest message.
          const latest=await db.from('messages').select('body').eq('conversation_id',input.conversationId).eq('direction','inbound')
            .not('body','is',null).order('occurred_at',{ascending:false}).limit(1).maybeSingle();
          if(latest.error)throw new Error('Survey preparation failed');
          const language=surveyLanguage(latest.data?.body);
          const {data,error}=await db.rpc('prepare_satisfaction_survey',{p_actor:actor,p_conversation:input.conversationId,p_request:input.requestId,
            p_language:language,p_body:surveyBody(language),p_phone:connection.phoneNumberId,p_allowed:allowed});
          if(error||!data)throw surveyRefusal(error?.message)??new Error('Survey preparation failed');
          const prepared=tagApprovedRecipient(data);
          return prepared.state==='new'?{...prepared,reply:{...prepared.reply,list:surveyList(input.requestId,language)}}:prepared;
        },
        finish:async(id,state,provider,errorCode)=>{
          const {error}=await db.rpc('finish_manual_reply',{p_request:id,p_state:state,p_provider:provider,p_error:errorCode});
          if(error)throw new Error('Survey settlement failed');
        },
      };
      return {repository,sender:new ConfiguredMetaMessageSender(connections,fetch,async(connection,reply)=>{
        const {data,error}=await db.rpc('is_allowed_whatsapp_identity',{p_phone:connection.phoneNumberId,p_identifier:reply.recipient,p_allowed:[]});
        return !error&&data===true;
      })};
    },
  });
}
