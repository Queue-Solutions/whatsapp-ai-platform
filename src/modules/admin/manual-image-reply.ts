import {z} from 'zod';
import {SendError,MAX_REPLY_IMAGE_BYTES,replyImageType} from '../whatsapp/sender';
import type {MessageSender,PreparedReply} from '../messaging/types';

const fieldsSchema=z.object({conversationId:z.uuid(),requestId:z.uuid(),caption:z.string().max(1024)}).strict();
export type ManualImageInput=z.infer<typeof fieldsSchema>;
type State='sending'|'sent'|'failed'|'needs_review';
export interface ManualImageReplyRepository {
  prepare(actor:string,input:ManualImageInput):Promise<{state:'new';reply:PreparedReply}|{state:State}>;
  attachMedia(requestId:string,mediaId:string):Promise<void>;
  finish(requestId:string,state:Exclude<State,'sending'>,providerId:string|null,error:string|null):Promise<void>;
}
export interface ImageReplySender extends MessageSender {upload(reply:PreparedReply,bytes:Uint8Array):Promise<string>}
/** Multipart overhead allowance on top of the largest accepted photo. */
const MAX_REQUEST_BYTES=MAX_REPLY_IMAGE_BYTES+64*1024;

/**
 * Send one staff photo. The session is verified before the upload is read, and
 * the database prepares (and guards) the reply before anything reaches Meta.
 * The photo itself is never stored by the platform or logged.
 */
export async function handleManualImageReply(request:Request,deps:{
  authenticate:(token:string)=>Promise<string|null>;
  services:()=>{repository:ManualImageReplyRepository;sender:ImageReplySender};
}){
  const respond=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
  const authorization=request.headers.get('authorization')??'';
  if(!authorization.startsWith('Bearer '))return respond({error:'Please sign in again.'},401);
  let actor:string|null;
  try{actor=await deps.authenticate(authorization.slice(7));}catch{return respond({error:'Could not verify your session.'},401);}
  if(!actor)return respond({error:'Please sign in again.'},401);
  const declared=Number(request.headers.get('content-length')??'0');
  if(!Number.isFinite(declared)||declared>MAX_REQUEST_BYTES)return respond({error:'The photo is too large. Choose one under 4 MB.'},413);
  let input:ManualImageInput;let bytes:Uint8Array;
  try{
    const form=await request.formData();
    const file=form.get('image');
    if(!(file instanceof Blob)||file.size<1||file.size>MAX_REPLY_IMAGE_BYTES)throw new Error();
    input=fieldsSchema.parse({conversationId:form.get('conversationId'),requestId:form.get('requestId'),caption:String(form.get('caption')??'')});
    bytes=new Uint8Array(await file.arrayBuffer());
    if(!replyImageType(bytes))throw new Error();
  }catch{return respond({error:'Choose a JPEG or PNG photo under 4 MB, with a caption of up to 1,024 characters.'},400);}
  let services:ReturnType<typeof deps.services>;
  let prepared:Awaited<ReturnType<ManualImageReplyRepository['prepare']>>;
  try{services=deps.services();prepared=await services.repository.prepare(actor,input);}
  catch{return respond({error:'Could not prepare this photo. Refresh and check your access, pause the assistant, and make sure the customer messaged within the last 24 hours.'},409);}
  if(prepared.state!=='new')return respond({state:prepared.state});
  let reply:PreparedReply;
  try{
    // Uploading reaches Meta but sends nothing to the customer: any failure here is a definite non-send.
    const mediaId=await services.sender.upload(prepared.reply,bytes);
    await services.repository.attachMedia(input.requestId,mediaId);
    reply={...prepared.reply,image_id:mediaId};
  }catch(error){
    try{await services.repository.finish(input.requestId,'failed',null,error instanceof SendError?error.code:'media_upload_failed');}catch{/* Expiry marks it for review. */}
    return respond({state:'failed'});
  }
  try{
    const provider=await services.sender.send(reply);
    await services.repository.finish(input.requestId,'sent',provider,null);
    return respond({state:'sent'});
  }catch(error){
    const state=error instanceof SendError&&!error.ambiguous?'failed':'needs_review';
    try{await services.repository.finish(input.requestId,state,null,error instanceof SendError?error.code:'manual_send_or_commit_unknown');}catch{/* Durable intent must never be sent again. Recovery marks it for review. */}
    return respond({state});
  }
}
