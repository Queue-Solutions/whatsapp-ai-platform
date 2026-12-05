import 'server-only';
import {OpenAiModerator} from '../moderation/provider';
import { readPilotConnection } from '@/config/whatsapp-connections';
import { createAdminClient } from '@/lib/supabase/client';
import { SupabaseMessagingRepository } from './supabase-repository';
import { MetaMessageSender } from '../whatsapp/sender';
import { echoStrategy } from './echo-strategy';
import { readAiKey, readAiMode } from '../ai/config';
import { OpenAiProvider } from '../ai/openai';
import { GroundedStrategy } from '../ai/grounded-strategy';
import { SupabaseUsageLedger } from '../ai/ledger';
import { KnowledgeRepository } from '../knowledge/repository';
import { OpenAiTranscriber } from '../ai/transcription';
export function createMessagingRuntime() {
  const connection=readPilotConnection();
  if(!connection)throw new Error('Pilot is not configured');
  const db=createAdminClient();
  const strategy = readAiMode() === 'ai'
    ? new GroundedStrategy(tenant => new KnowledgeRepository(db).forAssistant(tenant), new SupabaseUsageLedger(db), new OpenAiProvider(readAiKey()))
    : echoStrategy;
  const repository=new SupabaseMessagingRepository(db,connection.phoneNumberId,connection);
  return {connection,repository,sender:new MetaMessageSender(connection,fetch,reply=>repository.isAllowedIdentity(reply.recipient,[])),strategy,
    moderator:new OpenAiModerator(process.env.OPENAI_API_KEY,connection),
    // Voice notes are transcribed only when the assistant answers (AI mode).
    transcriber:readAiMode()==='ai'?new OpenAiTranscriber(process.env.OPENAI_API_KEY,connection,tenant=>transcriptionHints(db,tenant)):undefined};
}

/** Approved branch names help the transcriber spell places correctly. */
async function transcriptionHints(db:ReturnType<typeof createAdminClient>,tenant:string){
  const {facts}=await new KnowledgeRepository(db).published(tenant);
  return facts.flatMap(fact=>{
    if(fact.category!=='branch'||!fact.value||typeof fact.value!=='object')return [];
    const name=(fact.value as {name?:unknown}).name;
    return typeof name==='string'?[name]:[];
  });
}
