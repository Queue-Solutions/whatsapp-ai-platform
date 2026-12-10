import { SendError } from "../whatsapp/sender";
import type { MessageJob, MessageSender, MessagingRepository, ReplyStrategy } from "./types";

/**
 * How long a new customer message waits before it is answered, so the rest of
 * a quick burst ("01116657662", then "عماد") arrives first and is answered once.
 */
export const REPLY_SETTLE_MS = 3_000;

/** Reusable orchestration; no Next.js, Supabase SDK, or AI provider dependency. */
export async function processIncomingMessage(job: MessageJob, deps: {
  moderator?: import('../moderation/provider').ContentModerator;
  transcriber?: import('../ai/transcription').Transcriber;
  repository: MessagingRepository; sender: MessageSender; strategy: ReplyStrategy;
}): Promise<"sent" | "skipped" | "superseded" | "failed" | "needs_review"> {
  const { repository, sender, strategy } = deps;
  // Errors before prepare leave a recoverable processing lease; no external send occurred.
  let context = await repository.context(job);
  // A voice note the assistant would answer is transcribed once; a recovered job
  // reuses the stored transcript. The transcript is moderated like typed text.
  if(deps.transcriber&&needsTranscript(context)){
    if(!repository.recordTranscript)throw new Error('Transcript persistence unavailable');
    const result=context.mediaId?await deps.transcriber.transcribe({tenantId:context.tenantId,mediaId:context.mediaId}):{state:'unavailable' as const};
    if(result.state==='text'){await repository.recordTranscript(job,result.text);context={...context,text:result.text};}
    else context={...context,voiceIssue:result.state};
  }
  if(deps.moderator){
    if(!repository.moderate)throw new Error('Moderation persistence unavailable');
    // Recovered jobs reuse the durable verdict. Blocked customers never invoke the AI.
    const result=context.blocked?{state:'clear' as const,categories:[]}:context.moderationState==='clear'?{state:'clear' as const,categories:[]}:await deps.moderator.check(context);
    if(!await repository.moderate(job,result))return 'skipped';
  }
  const decision = await strategy.reply({ ...context, requestKey: `message:${job.inbound_message_id}` });
  // The customer wrote again while this reply was being prepared. Nothing was
  // sent: the newer message is answered next, together with this one.
  if (repository.supersede && await repository.supersede(job)) return "superseded";
  if (typeof decision !== 'string' && !repository.prepareDecision) throw new Error('Structured reply persistence unavailable');
  const reply = typeof decision === 'string' ? await repository.prepare(job, decision) : await repository.prepareDecision!(job, decision);
  if (!reply) return "skipped";
  // prepare durably records 'sending' before the external side effect.
  try {
    const providerId = await sender.send(reply);
    await repository.complete(job, providerId);
    return "sent";
  } catch (error) {
    const state = error instanceof SendError && !error.ambiguous ? "failed" : "needs_review";
    await repository.fail(job, state, error instanceof SendError ? error.code : "send_or_commit_unknown");
    return state;
  }
}
function needsTranscript(context:import('./types').MessageContext){
  return context.type==='audio'&&!context.text?.trim()&&context.eligible===true&&!context.blocked;
}
export async function drainMessages(deps: Parameters<typeof processIncomingMessage>[1], limit = 3, claimWindowMs = 5_000, supersededWindowMs = 35_000) {
  const results: string[] = [];
  const started=Date.now();
  for (let i = 0; i < limit; i++) {
    // Retry immediate pre-send failures in this invocation, but never start
    // another potentially slow model request after the bounded claim window.
    // A dropped (superseded) reply means a newer message is waiting: answer it
    // now while the invocation still has time.
    const elapsed=Date.now()-started;
    if(i>0&&elapsed>=claimWindowMs&&!(results.at(-1)==='superseded'&&elapsed<supersededWindowMs))break;
    const job = await deps.repository.claim();
    if (!job) break;
    try{results.push(await processIncomingMessage(job, deps));}
    catch{
      if(!deps.repository.recover)throw new Error('Processing recovery unavailable');
      results.push(`recovered:${await deps.repository.recover(job,'processing_error')}`);
    }
  }
  return results;
}
