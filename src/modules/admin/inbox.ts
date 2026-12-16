import {AI_RECOVERY_SUMMARY} from '../ai/recovery';
import type { SupabaseClient } from '@supabase/supabase-js';
import {normalizeEgyptianMobile} from '../whatsapp/identity';
export type InboxFilter = 'all' | 'attention' | 'complaints' | 'resolved';
export type AttentionAction = 'reply' | 'pause' | 'resolve' | 'resume' | 'flag' | 'unflag' | 'complaint' | 'remove_complaint';
export type Conversation = {id:string;automation_mode:'auto'|'human';status:string;last_inbound_at:string;updated_at:string;customer_id:string;name:string;phone:string|null;username:string|null;
  attention_state:'none'|'waiting'|'in_progress'|'resolved';attention_reason:string|null;attention_summary:string;attention_since:string|null;resolved_at:string|null;is_complaint:boolean;attention_message_id:string|null;followup_state:'none'|'collecting'|'ready'|'declined';followup_name:string|null;followup_phone:string|null;followup_purpose?:string;followup_role?:string|null;blocked?:boolean};
export type InboxCounts = Record<InboxFilter,number>;
export const attentionReason = (reason:string|null,summary?:string) => summary===AI_RECOVERY_SUMMARY?'Assistant reply needs review':({career_application:'Job enquiry',moderation_review:'Content check needs review',human_requested:'Requested a person',complaint:'Complaint',manual:'Flagged by you',low_rating:'Low satisfaction rating',customer_follow_up:'Customer followed up',knowledge_gap:'Missing business information'}[reason??'']??'Personal attention');
type ConversationAssistantState = Pick<Conversation,'attention_state'|'automation_mode'|'blocked'> & Partial<Pick<Conversation,'id'>>;
export function conversationAssistantEnabled(c:ConversationAssistantState,availability?:AssistantAvailability|null) {
  if(c.blocked||c.automation_mode!=='auto')return false;
  if(!availability||availability.scope==='all')return true;
  if(availability.scope==='off')return false;
  return !!c.id&&availability.selectedConversationIds.includes(c.id);
}
export function conversationHasActiveIssue(c:Pick<Conversation,'attention_state'>) {
  return c.attention_state==='waiting'||c.attention_state==='in_progress';
}
/** An open ticket that carries a reason (flag, complaint, request…); replying personally alone is not a flag. */
export function conversationFlagged(c:Pick<Conversation,'attention_state'|'attention_reason'>) {
  return conversationHasActiveIssue(c)&&!!c.attention_reason;
}
export function conversationStateLabel(c:ConversationAssistantState,availability?:AssistantAvailability|null) {
  if(c.blocked)return 'Blacklisted · Replies blocked';
  const assistantOn=conversationAssistantEnabled(c,availability);
  const assistantState=assistantOn?'Assistant on':c.automation_mode==='human'?'Assistant paused':'Assistant off';
  // A resolved ticket is closed: the chat shows its live assistant state only.
  if(c.attention_state==='in_progress')return `Replying personally · ${assistantState}`;
  if(c.attention_state==='waiting')return assistantOn?'Needs review · Assistant on':c.automation_mode==='human'?'Needs you · Assistant paused':'Needs review · Assistant off';
  return assistantState;
}
export function waitingLabel(since:string|null,now=Date.now()) {
  if(!since)return 'Needs attention';
  const minutes=Math.max(0,Math.floor((now-Date.parse(since))/60000));
  return minutes<1?'Waiting just now':minutes<60?`Waiting ${minutes} min`:minutes<1440?`Waiting ${Math.floor(minutes/60)}h ${minutes%60}m`:`Waiting ${Math.floor(minutes/1440)}d ${Math.floor(minutes%1440/60)}h`;
}

export type MediaResult={state:'ready';url:string}|{state:'unavailable'|'too_large'};
export type MessageSender='assistant'|'you'|'team'|'business_app'|'survey';
export type InboxMessage = {id:string;direction:string;body:string|null;message_type:string;media_id?:string|null;delivery_status:string;occurred_at:string;created_at:string;sender?:MessageSender|null;author?:string};
type ReplyAuthor={actorId:string;name:string|null};
/**
 * Who sent an outgoing message. Assistant replies are always prepared for the
 * customer message they answer; dashboard replies and surveys are recorded
 * with the team member who sent them; anything else on the number was sent
 * from the WhatsApp Business app (ingested from its message echoes).
 */
export function messageSender(message:{direction:string;message_type:string;reply_to_message_id?:string|null},manualActor:string|null|undefined,viewer:string|null|undefined):MessageSender|null {
  if(message.direction!=='outbound')return null;
  if(message.reply_to_message_id)return 'assistant';
  // Surveys are sent from the dashboard too, but are labelled as surveys.
  if(message.message_type==='interactive'&&manualActor)return 'survey';
  if(manualActor)return viewer&&manualActor===viewer?'you':'team';
  return 'business_app';
}
export type InboxEvent = {id:string;event_type:string;created_at:string};
export type AssistantScope = 'all'|'off'|'selected';
export type AssistantApprovedRecipient = {recipient:string;displayName:string|null;conversationId:string|null;createdAt:string};
export type AssistantAvailability = {channelId:string;scope:AssistantScope;selectedConversationIds:string[];approvedRecipients:AssistantApprovedRecipient[];selectedOnly?:boolean;allChatsUnlocked?:boolean};
export function availabilityChannel<T extends {dashboard_active:boolean}>(channels:T[]):T|null {
  const primary=channels.filter(channel=>channel.dashboard_active);
  return primary.length===1?primary[0]:primary.length===0&&channels.length===1?channels[0]:null;
}
/** Reads and mode controls run as the signed-in member and remain protected by RLS. */
export class InboxRepository {
  constructor(private db:SupabaseClient){}
  async counts(tenant:string,channelId?:string):Promise<InboxCounts>{
    const base=()=>{let query=this.db.from('conversations').select('id',{count:'exact',head:true}).eq('tenant_id',tenant);if(channelId)query=query.eq('channel_id',channelId);return query;};
    const rows=await Promise.all([base(),base().in('attention_state',['waiting','in_progress']),base().eq('is_complaint',true),base().eq('attention_state','resolved')]);
    if(rows.some(r=>r.error))throw new Error('Could not load inbox counts.');
    return {all:rows[0].count??0,attention:rows[1].count??0,complaints:rows[2].count??0,resolved:rows[3].count??0};
  }
  async conversations(tenant:string,filter:InboxFilter='all',limit=50,channelId?:string):Promise<Conversation[]>{
    let query=this.db.from('conversations').select('id,automation_mode,status,last_inbound_at,updated_at,customer_id,attention_state,attention_reason,attention_summary,attention_since,resolved_at,is_complaint,attention_message_id,followup_state,followup_name,followup_phone,followup_purpose,followup_role').eq('tenant_id',tenant);
    if(filter==='attention')query=query.in('attention_state',['waiting','in_progress']);
    if(filter==='complaints')query=query.eq('is_complaint',true);
    if(filter==='resolved')query=query.eq('attention_state','resolved');
    if(channelId)query=query.eq('channel_id',channelId);
    const {data,error}=await query.order(filter==='attention'?'attention_since':'last_inbound_at',{ascending:filter==='attention'}).order('id').limit(limit);
    if(error)throw new Error('Could not load conversations.');
    if(!data.length)return [];
    const customers=await this.db.from('customers').select('id,display_name,whatsapp_id,whatsapp_username').eq('tenant_id',tenant).in('id',data.map(c=>c.customer_id));
    if(customers.error)throw new Error('Could not load customer details.');
    const blocks=await this.db.from('customer_blacklist').select('customer_id,state').eq('tenant_id',tenant).in('customer_id',data.map(c=>c.customer_id));
    if(blocks.error)throw new Error('Could not load block status.');
    return data.map(c=>{const customer=customers.data.find(x=>x.id===c.customer_id);return {...c,blocked:blocks.data.some(b=>b.customer_id===c.customer_id&&b.state!=='removed'),name:customer?.display_name||(customer?.whatsapp_username?`@${customer.whatsapp_username}`:'WhatsApp customer'),phone:customer?.whatsapp_id??null,username:customer?.whatsapp_username??null};});
  }
  async messages(tenant:string,conversation:string,limit=100):Promise<InboxMessage[]>{
    const {data,error}=await this.db.from('messages').select('id,direction,body,message_type,media_id,delivery_status,occurred_at,created_at,reply_to_message_id')
      .eq('tenant_id',tenant).eq('conversation_id',conversation).order('occurred_at',{ascending:false}).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(limit);
    if(error)throw new Error('Could not load messages.');
    const outbound=data.filter(m=>m.direction==='outbound'&&!m.reply_to_message_id).map(m=>m.id);
    // The sender label is a convenience: if it cannot be loaded, show the messages without it.
    const [authors,session]=await Promise.all([outbound.length?this.replyAuthors(tenant,conversation,outbound):new Map<string,ReplyAuthor>(),
      this.db.auth.getSession().catch(()=>({data:{session:null}}))]);
    const viewer=session.data.session?.user.id??null;
    return data.reverse().map(({reply_to_message_id,...m})=>{
      const author=authors?.get(m.id);
      const sender=authors?messageSender({...m,reply_to_message_id},author?.actorId,viewer):null;
      return {...m,sender,...(sender==='team'&&author?.name?{author:author.name}:{})};
    });
  }
  /** Who wrote each dashboard reply; names need the reply-authors database function. */
  private async replyAuthors(tenant:string,conversation:string,outbound:string[]):Promise<Map<string,ReplyAuthor>|null>{
    const named=await this.db.rpc('conversation_reply_authors',{p_conversation:conversation});
    if(!named.error)return new Map(((named.data??[]) as Array<{outbound_id:string;actor_id:string;author:string|null}>)
      .map(row=>[row.outbound_id,{actorId:row.actor_id,name:row.author?.trim()||null}]));
    const plain=await this.db.from('manual_reply_requests').select('outbound_id,actor_id').eq('tenant_id',tenant).eq('conversation_id',conversation).in('outbound_id',outbound);
    if(plain.error)return null;
    return new Map((plain.data??[]).map(row=>[row.outbound_id as string,{actorId:row.actor_id as string,name:null}]));
  }
  async events(tenant:string,conversation:string):Promise<InboxEvent[]>{
    const {data,error}=await this.db.from('conversation_events').select('id,event_type,created_at')
      .eq('tenant_id',tenant).eq('conversation_id',conversation).order('created_at',{ascending:false}).limit(10);
    if(error)throw new Error('Could not load activity.');return data;
  }
  async attentionMessage(tenant:string,conversation:string,id:string):Promise<InboxMessage|null>{
    const {data,error}=await this.db.from('messages').select('id,direction,body,message_type,delivery_status,occurred_at,created_at')
      .eq('tenant_id',tenant).eq('conversation_id',conversation).eq('id',id).eq('direction','inbound').maybeSingle();
    if(error)throw new Error('Could not load the unanswered question. Refresh and try again.');
    return data;
  }
  async attention(conversation:Conversation,action:AttentionAction){
    const {error}=await this.db.rpc('manage_conversation_attention',{p_conversation:conversation.id,p_action:action,p_expected:conversation.updated_at});
    if(error)throw new Error('Could not update this conversation. Refresh it and check your access before trying again.');
  }
  async resetContext(conversation:Conversation){
    const {error}=await this.db.rpc('reset_conversation_context',{p_conversation:conversation.id,p_expected:conversation.updated_at});
    if(error)throw new Error('Could not reset the agent context. Refresh the conversation and try again.');
  }
  async assistantAvailability(tenant:string):Promise<AssistantAvailability>{
    const channels=await this.db.from('whatsapp_channels').select('id,assistant_scope,dashboard_active,mode').eq('tenant_id',tenant).eq('enabled',true);
    const channel=availabilityChannel(channels.data??[]);
    if(channels.error||!channel)throw new Error('Could not load assistant availability.');
    const selected=await this.db.from('assistant_selected_conversations').select('conversation_id').eq('tenant_id',tenant).eq('channel_id',channel.id);
    if(selected.error)throw new Error('Could not load selected chats.');
    const approved=await this.db.from('assistant_approved_recipients').select('recipient,display_name,conversation_id,created_at')
      .eq('tenant_id',tenant).eq('channel_id',channel.id).order('created_at');
    if(approved.error)throw new Error('Could not load approved phone numbers.');
    const unlocked=channel.mode==='pilot'?await this.db.rpc('assistant_all_chats_unlocked',{p_channel:channel.id}):{data:true,error:null};
    if(unlocked.error)throw new Error('Could not load assistant availability.');
    return {channelId:channel.id,scope:channel.assistant_scope as AssistantScope,selectedConversationIds:(selected.data??[]).map(row=>row.conversation_id),
      approvedRecipients:(approved.data??[]).map(row=>({recipient:row.recipient,displayName:row.display_name,conversationId:row.conversation_id,createdAt:row.created_at})),selectedOnly:channel.mode==='pilot',allChatsUnlocked:unlocked.data===true};
  }
  async setAssistantAvailability(channelId:string,scope:AssistantScope,selectedConversationIds:string[]){
    const {error}=await this.db.rpc('set_assistant_availability',{p_channel:channelId,p_scope:scope,p_selected:selectedConversationIds});
    if(error)throw new Error('Could not update assistant availability. Approve at least one phone number, then try again.');
  }
  async approveRecipient(channelId:string,phone:string,name:string):Promise<string>{
    const canonical=normalizeEgyptianMobile(phone);if(!canonical)throw new Error('Enter a valid Egyptian mobile number, such as 01012345678.');
    const {data,error}=await this.db.rpc('approve_assistant_recipient',{p_channel:channelId,p_phone:canonical,p_name:name.trim()||null});
    if(error)throw new Error('Could not approve this number. Check your admin access and try again.');return data as string;
  }
  async removeRecipient(channelId:string,phone:string){
    const canonical=normalizeEgyptianMobile(phone);if(!canonical)throw new Error('Invalid approved phone number.');
    const {error}=await this.db.rpc('remove_assistant_recipient',{p_channel:channelId,p_phone:canonical});
    if(error)throw new Error('Could not remove this number. Check your admin access and try again.');
  }
  /**
   * A private object URL for a message photo or voice note. 'unavailable' means
   * WhatsApp no longer has it; 'too_large' means it exists but is too large to serve.
   */
  async media(messageId:string):Promise<MediaResult>{
    const {data,error}=await this.db.auth.getSession();if(error||!data.session)throw new Error('Please sign in again.');
    const response=await fetch(`/api/dashboard/message-media?message=${encodeURIComponent(messageId)}`,{headers:{Authorization:`Bearer ${data.session.access_token}`},cache:'no-store'});
    if(!response.ok)return {state:response.status===413?'too_large':'unavailable'};
    return {state:'ready',url:URL.createObjectURL(await response.blob())};
  }
  async image(messageId:string):Promise<string|null>{const result=await this.media(messageId);return result.state==='ready'?result.url:null;}
  async sendImage(conversationId:string,requestId:string,image:Blob,caption:string){
    const {data,error}=await this.db.auth.getSession();if(error||!data.session)throw new Error('Please sign in again.');
    const form=new FormData();
    form.append('conversationId',conversationId);form.append('requestId',requestId);form.append('caption',caption);form.append('image',image,'photo');
    const response=await fetch('/api/dashboard/reply-image',{method:'POST',headers:{Authorization:`Bearer ${data.session.access_token}`},body:form,signal:AbortSignal.timeout(55000)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not send the photo. Refresh to check its status.');
    return result.state as 'sent'|'sending'|'failed'|'needs_review';
  }
  async send(conversationId:string,requestId:string,text:string){
    const {data,error}=await this.db.auth.getSession();if(error||!data.session)throw new Error('Please sign in again.');
    const response=await fetch('/api/dashboard/reply',{method:'POST',headers:{Authorization:`Bearer ${data.session.access_token}`,'Content-Type':'application/json'},
      body:JSON.stringify({conversationId,requestId,text}),signal:AbortSignal.timeout(45000)});
    const result=await response.json();
    if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not send. Refresh to check the reply status.');
    return result.state as 'sent'|'sending'|'failed'|'needs_review';
  }
  /** Send the 1-5 satisfaction survey. The request id makes a retry safe. */
  async sendSurvey(conversationId:string,requestId:string){
    const {data,error}=await this.db.auth.getSession();if(error||!data.session)throw new Error('Please sign in again.');
    const response=await fetch('/api/dashboard/survey',{method:'POST',headers:{Authorization:`Bearer ${data.session.access_token}`,'Content-Type':'application/json'},
      body:JSON.stringify({conversationId,requestId}),signal:AbortSignal.timeout(25000)});
    const result=await response.json();
    if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not send the survey. Refresh to check its status.');
    return result.state as 'sent'|'sending'|'failed'|'needs_review';
  }
  /** The latest survey in this conversation, if any. */
  async latestSurvey(tenant:string,conversation:string):Promise<Survey|null>{
    const {data,error}=await this.db.from('satisfaction_surveys').select('id,score,created_at,responded_at').eq('tenant_id',tenant).eq('conversation_id',conversation)
      .order('created_at',{ascending:false}).limit(1).maybeSingle();
    if(error)throw new Error('Could not load the survey.');
    return data as Survey|null;
  }
}
export type Survey={id:string;score:number|null;created_at:string;responded_at:string|null};

/** Western digits of an Egyptian mobile in the stored 20XXXXXXXXXX form, or '' if not recognisable. */
export function egyptMobileDigits(value:string):string{
  let digits=value.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[۰-۹]/g,d=>String(d.charCodeAt(0)-0x6f0)).replace(/\D/g,'');
  if(digits.startsWith('0020'))digits=digits.slice(2);
  if(/^01[0125]\d{8}$/.test(digits))digits=`2${digits}`;else if(/^1[0125]\d{8}$/.test(digits))digits=`20${digits}`;
  return /^201[0125]\d{8}$/.test(digits)?digits:'';
}
/** The saved tester name, else the WhatsApp profile name of the linked chat, else a neutral label. */
export function recipientName(recipient:{displayName:string|null;conversationId:string|null},chats:Array<{id:string;name:string}>):string{
  const profile=chats.find(chat=>chat.id===recipient.conversationId)?.name;
  return recipient.displayName||(profile&&profile!=='WhatsApp customer'?profile:'Approved tester');
}

const REPLY_IMAGE_TARGET_BYTES=3.5*1024*1024,REPLY_IMAGE_MAX_SIDE=2048;
/**
 * Prepare a staff photo for WhatsApp in the browser: small JPEG/PNG files are
 * sent unchanged; anything larger, wider than 2048 px, or in another format
 * (HEIC, WebP) is redrawn as a JPEG that fits the upload limit.
 */
export async function prepareReplyImage(file:File):Promise<Blob>{
  if(!file.type.startsWith('image/'))throw new Error('Choose a photo (JPEG or PNG).');
  const bitmap=await createImageBitmap(file).catch(()=>null);
  if(!bitmap)throw new Error('This photo format is not supported. Choose a JPEG or PNG.');
  const fits=['image/jpeg','image/png'].includes(file.type)&&file.size<=REPLY_IMAGE_TARGET_BYTES&&Math.max(bitmap.width,bitmap.height)<=REPLY_IMAGE_MAX_SIDE;
  if(fits){bitmap.close();return file;}
  const scale=Math.min(1,REPLY_IMAGE_MAX_SIDE/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement('canvas');canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);
  const context=canvas.getContext('2d');if(!context)throw new Error('Could not prepare this photo.');
  context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  for(const quality of [0.85,0.75,0.6]){
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(blob&&blob.size<=REPLY_IMAGE_TARGET_BYTES)return blob;
  }
  throw new Error('This photo is too large to send. Choose a smaller one.');
}
