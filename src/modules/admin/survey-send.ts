import {z} from 'zod';
import {SendError} from '../whatsapp/sender';
import type {MessageSender,PreparedReply} from '../messaging/types';

const requestSchema=z.object({conversationId:z.uuid(),requestId:z.uuid()}).strict();
export type SurveyInput=z.infer<typeof requestSchema>;
type State='sending'|'sent'|'failed'|'needs_review';
/** A survey the database refused for a reason staff can act on. */
export class SurveyRefused extends Error {
  constructor(public readonly reason:'already_sent'|'window_closed'|'blocked'){super(reason);}
}
const refusal={
  already_sent:'A survey was already sent in this conversation in the last 24 hours.',
  window_closed:'The customer last messaged more than 24 hours ago. WhatsApp allows a survey only within 24 hours of their last message.',
  blocked:'This customer is blacklisted.',
};
export interface SurveyRepository {
  prepare(actor:string,input:SurveyInput):Promise<{state:'new';reply:PreparedReply}|{state:State}>;
  finish(requestId:string,state:Exclude<State,'sending'>,providerId:string|null,error:string|null):Promise<void>;
}
/**
 * Send one satisfaction survey. The session is verified first, the database
 * prepares (and guards) the survey before anything reaches Meta, and a send
 * whose outcome is unknown is marked for review and never repeated.
 */
export async function handleSurveySend(request:Request,deps:{
  authenticate:(token:string)=>Promise<string|null>;
  services:()=>{repository:SurveyRepository;sender:MessageSender};
}){
  const respond=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
  const authorization=request.headers.get('authorization')??'';
  if(!authorization.startsWith('Bearer '))return respond({error:'Please sign in again.'},401);
  let actor:string|null;
  try{actor=await deps.authenticate(authorization.slice(7));}catch{return respond({error:'Could not verify your session.'},401);}
  if(!actor)return respond({error:'Please sign in again.'},401);
  let input:SurveyInput;
  try{
    const text=await request.text();
    if(text.length>2000)throw new Error();
    input=requestSchema.parse(JSON.parse(text));
  }catch{return respond({error:'Invalid survey request.'},400);}
  let services:ReturnType<typeof deps.services>;
  let prepared:Awaited<ReturnType<SurveyRepository['prepare']>>;
  try{services=deps.services();prepared=await services.repository.prepare(actor,input);}
  catch(error){
    return respond({error:error instanceof SurveyRefused?refusal[error.reason]:'Could not prepare the survey. Refresh and check your access, then try again.'},409);
  }
  if(prepared.state!=='new')return respond({state:prepared.state});
  try{
    const provider=await services.sender.send(prepared.reply);
    await services.repository.finish(input.requestId,'sent',provider,null);
    return respond({state:'sent'});
  }catch(error){
    const state=error instanceof SendError&&!error.ambiguous?'failed':'needs_review';
    try{await services.repository.finish(input.requestId,state,null,error instanceof SendError?error.code:'survey_send_or_commit_unknown');}catch{/* Expiry marks it for review. */}
    return respond({state});
  }
}

/** Map the database's guard messages to a reason staff can act on. */
export function surveyRefusal(message:string|undefined){
  if(!message)return null;
  if(message.includes('Survey already sent'))return new SurveyRefused('already_sent');
  if(message.includes('Customer service window expired'))return new SurveyRefused('window_closed');
  if(message.includes('Customer is blacklisted'))return new SurveyRefused('blocked');
  return null;
}
