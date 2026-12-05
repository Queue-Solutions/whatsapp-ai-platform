import type {SupabaseClient} from '@supabase/supabase-js';
import {connectionForChannel,type WhatsAppConnection} from '../../config/whatsapp-connections';
import {OpenAiModerator} from '../moderation/provider';
import {downloadWhatsAppMedia,MediaTooLargeError,type MediaKind} from '../whatsapp/media';
import {z} from 'zod';
/**
 * Serve one dashboard photo or voice note to a verified session; the loader
 * enforces tenant access. 413 means WhatsApp has it but it is too large to serve.
 */
export async function handleDashboardMedia(request:Request,deps:{
  authenticate:(token:string)=>Promise<boolean>;
  load:(token:string,message:string)=>Promise<{bytes:Uint8Array;mime:string}|null>;
}){
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"};
  const fail=(status:number)=>Response.json({error:status===413?'Too large to play here.':'Media unavailable.'},{status,headers});
  const authorization=request.headers.get('authorization');
  if(!authorization?.startsWith('Bearer '))return fail(401);
  const token=authorization.slice(7);
  try{if(!await deps.authenticate(token))return fail(401);}catch{return fail(401);}
  const id=z.uuid().safeParse(new URL(request.url).searchParams.get('message'));if(!id.success)return fail(400);
  try{const media=await deps.load(token,id.data);if(!media)return fail(404);
    return new Response(new Uint8Array(media.bytes),{headers:{...headers,'Content-Type':media.mime}});
  }catch(error){return fail(error instanceof MediaTooLargeError?413:404);}
}

export const handleDashboardImage=handleDashboardMedia;
export const handleBlacklistImage=handleDashboardMedia;

/** Caller supplies the authenticated user client, never a service-role client. */
export async function loadBlacklistImage(db:SupabaseClient,id:string,pilot:WhatsAppConnection|null=null){
  const {data:block,error}=await db.from('customer_blacklist').select('tenant_id').eq('message_id',id).maybeSingle();
  if(error||!block)return null;
  const {data:m,error:messageError}=await db.from('messages').select('media_id,channel_id,message_type').eq('tenant_id',block.tenant_id).eq('id',id).single();
  if(messageError||m.message_type!=='image'||!m.media_id)return null;
  const {data:ch,error:channelError}=await db.from('whatsapp_channels').select('phone_number_id,mode').eq('tenant_id',block.tenant_id).eq('id',m.channel_id).single();
  if(channelError||!ch)return null;
  const connection=connectionForChannel(pilot?[pilot]:[],{...ch,tenant_id:block.tenant_id});
  if(!connection)return null;
  return new OpenAiModerator(undefined,connection).image(m.media_id);
}

const MEDIA_KINDS:Record<string,MediaKind>={image:'image',audio:'audio'};
/**
 * A photo or voice note in a conversation the signed-in member can read. The
 * user client applies row-level security, so another tenant's message is simply
 * not found. Meta keeps media for a limited time; expired media returns null.
 */
export async function loadMessageMedia(db:SupabaseClient,id:string,pilot:WhatsAppConnection|null=null,fetcher:typeof fetch=fetch){
  const {data:m,error}=await db.from('messages').select('tenant_id,media_id,channel_id,message_type').eq('id',id).maybeSingle();
  const kind=m?MEDIA_KINDS[m.message_type]:undefined;
  if(error||!m||!kind||!m.media_id)return null;
  const {data:ch,error:channelError}=await db.from('whatsapp_channels').select('phone_number_id,mode').eq('tenant_id',m.tenant_id).eq('id',m.channel_id).single();
  if(channelError||!ch)return null;
  const connection=connectionForChannel(pilot?[pilot]:[],{...ch,tenant_id:m.tenant_id});
  if(!connection)return null;
  return downloadWhatsAppMedia(connection,m.media_id,kind,fetcher);
}
