import type {SupabaseClient} from '@supabase/supabase-js';
import {connectionForChannel,type WhatsAppConnection} from '@/config/whatsapp-connections';

/**
 * Resolve the channel credential and the recipient allowlist for a staff reply.
 * The browser supplies only a conversation id, never the tenant or credential.
 * The database guard re-checks every condition when the reply is prepared.
 */
export async function manualReplyTarget(db:SupabaseClient,connections:WhatsAppConnection[],conversationId:string){
  const conversation=await db.from('conversations').select('tenant_id,channel_id,reply_recipient').eq('id',conversationId).single();
  if(conversation.error||!conversation.data)throw new Error('Reply preparation failed');
  const channel=await db.from('whatsapp_channels').select('tenant_id,phone_number_id,mode')
    .eq('tenant_id',conversation.data.tenant_id).eq('id',conversation.data.channel_id).single();
  const connection=channel.data&&connectionForChannel(connections,channel.data);
  if(channel.error||!connection?.sendEnabled)throw new Error('Reply channel unavailable');
  const approvals=await db.from('assistant_approved_recipients').select('recipient')
    .eq('tenant_id',conversation.data.tenant_id).eq('channel_id',conversation.data.channel_id);
  if(approvals.error)throw new Error('Reply preparation failed');
  const allowed=(approvals.data??[]).map(row=>row.recipient as string);
  // With the database-locked Assistant on active, staff may reply to any customer
  // of this channel; the database recipient guard enforces the same lock again.
  if(channel.data.mode==='pilot'){
    const all=await db.rpc('whatsapp_pilot_all_chats',{p_channel:conversation.data.channel_id});
    if(all.error)throw new Error('Reply preparation failed');
    if(all.data===true&&conversation.data.reply_recipient)allowed.push(conversation.data.reply_recipient);
  }
  return {connection,allowed};
}

export const tagApprovedRecipient=<T extends {reply?:object}>(data:T)=>data.reply?{...data,reply:{...data.reply,authorization_scope:'approved_recipient' as const}}:data;
