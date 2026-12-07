import type { WhatsAppConnection } from '@/config/whatsapp-connections';
import type { MessageSender, PreparedReply } from "../messaging/types";
import { allowedRecipient, bsuidPattern } from './identity';
export class SendError extends Error {
  constructor(public readonly ambiguous: boolean, public readonly code: string) { super(code); }
}
export class MetaMessageSender implements MessageSender {
  private connection: WhatsAppConnection;
  constructor(input: WhatsAppConnection, private request: typeof fetch = fetch,
    private authorize?: (reply:PreparedReply)=>Promise<boolean>) { this.connection = input; }
  async send(reply: PreparedReply): Promise<string> {
    const connection = this.connection;
    const validMode = connection.mode === 'test' || (connection.mode === 'pilot' && !!connection.tenantId && reply.tenant_id === connection.tenantId);
    const authorized=connection.mode==='pilot'?reply.authorization_scope==='approved_recipient'&&!!this.authorize&&await this.authorize(reply)
      :allowedRecipient(reply.recipient,reply.recipient_aliases??[],connection.recipients);
    if (!validMode || !connection.sendEnabled || reply.phone_number_id !== connection.phoneNumberId || !authorized) {
      throw new SendError(false, connection.mode === 'test' ? 'test_guard_rejected' : 'pilot_guard_rejected');
    }
    if (reply.list && !validList(reply.body, reply.list)) throw new SendError(false, 'invalid_list_message');
    let response: Response;
    try {
      response = await this.request(`https://graph.facebook.com/${connection.graphVersion}/${reply.phone_number_id}/messages`, {
        method: "POST", headers: { Authorization: `Bearer ${connection.accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual",
          ...(bsuidPattern.test(reply.recipient)?{recipient:reply.recipient}:{to:reply.recipient}),
          ...(reply.list
            ? { type: "interactive", interactive: { type: "list", body: { text: reply.body },
                action: { button: reply.list.button, sections: [{ title: reply.list.section, rows: reply.list.rows }] } } }
            : reply.image_id
            ? { type: "image", image: { id: reply.image_id, ...(reply.body.trim() ? { caption: reply.body } : {}) } }
            : { type: "text", text: { preview_url: false, body: reply.body } }) }),
        signal: AbortSignal.timeout(8000),
      });
    } catch { throw new SendError(true, "network_outcome_unknown"); }
    if (!response.ok) {
      let code = `meta_http_${response.status}`;
      // Keep only numeric provider codes; response text can contain private data.
      try {
        const data = await response.json();
        if (Number.isSafeInteger(data.error?.code)) code += `_code_${data.error.code}`;
        if (Number.isSafeInteger(data.error?.error_subcode)) code += `_subcode_${data.error.error_subcode}`;
      } catch { /* Non-JSON errors retain the HTTP status. */ }
      throw new SendError(response.status >= 500, code);
    }
    try {
      const data = await response.json();
      if (typeof data.messages?.[0]?.id !== "string") throw new Error();
      return data.messages[0].id;
    } catch { throw new SendError(true, "meta_response_unknown"); }
  }
}

/** WhatsApp's list-message limits, checked before anything reaches Meta. */
function validList(body:string,list:NonNullable<PreparedReply['list']>){
  const size=(text:string)=>[...text].length;
  const ids=new Set(list.rows.map(row=>row.id));
  return size(body.trim())>=1&&size(body)<=4096&&size(list.button)>=1&&size(list.button)<=20&&size(list.section)>=1&&size(list.section)<=24
    &&list.rows.length>=1&&list.rows.length<=10&&ids.size===list.rows.length
    &&list.rows.every(row=>size(row.id)>=1&&size(row.id)<=200&&size(row.title)>=1&&size(row.title)<=24);
}

export const MAX_REPLY_IMAGE_BYTES=4*1024*1024;
/** JPEG or PNG by file signature, never by the browser-declared type. */
export function replyImageType(bytes:Uint8Array):'image/jpeg'|'image/png'|null {
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return 'image/jpeg';
  if(bytes.length>=8&&[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a].every((value,index)=>bytes[index]===value))return 'image/png';
  return null;
}
/**
 * Upload a photo to Meta for one prepared reply. Uploading sends nothing to
 * the customer; the same channel guard as sending still applies. Any failure
 * is a definite non-send.
 */
export async function uploadReplyImage(connection:WhatsAppConnection,reply:PreparedReply,bytes:Uint8Array,request:typeof fetch=fetch):Promise<string>{
  const validMode=connection.mode==='test'||(connection.mode==='pilot'&&!!connection.tenantId&&reply.tenant_id===connection.tenantId);
  const type=replyImageType(bytes);
  if(!validMode||!connection.sendEnabled||reply.phone_number_id!==connection.phoneNumberId)throw new SendError(false,'upload_guard_rejected');
  if(!type||bytes.length>MAX_REPLY_IMAGE_BYTES)throw new SendError(false,'invalid_image');
  const form=new FormData();
  form.append('messaging_product','whatsapp');form.append('type',type);
  form.append('file',new Blob([new Uint8Array(bytes)],{type}),type==='image/png'?'reply.png':'reply.jpg');
  let response:Response;
  try{
    response=await request(`https://graph.facebook.com/${connection.graphVersion}/${connection.phoneNumberId}/media`,{
      method:'POST',headers:{Authorization:`Bearer ${connection.accessToken}`},body:form,signal:AbortSignal.timeout(20000),redirect:'error'});
  }catch{throw new SendError(false,'media_upload_failed');}
  if(!response.ok)throw new SendError(false,`media_upload_http_${response.status}`);
  try{
    const data=await response.json();
    if(typeof data.id!=='string'||!/^\d{1,100}$/.test(data.id))throw new Error();
    return data.id;
  }catch{throw new SendError(false,'media_upload_response_invalid');}
}

/** Manual replies select credentials only after the database has prepared a guarded send. */
export class ConfiguredMetaMessageSender implements MessageSender {
  constructor(private connections: WhatsAppConnection[], private request: typeof fetch = fetch,
    private authorize?: (connection:WhatsAppConnection,reply:PreparedReply)=>Promise<boolean>) {}
  async send(reply: PreparedReply): Promise<string> {
    const connection = this.connections.find(c => c.phoneNumberId === reply.phone_number_id
      && c.tenantId === reply.tenant_id);
    if (!connection) throw new SendError(false, 'channel_guard_rejected');
    return new MetaMessageSender(connection,this.request,this.authorize?candidate=>this.authorize!(connection,candidate):undefined).send(reply);
  }
  async upload(reply: PreparedReply, bytes: Uint8Array): Promise<string> {
    const connection = this.connections.find(c => c.phoneNumberId === reply.phone_number_id
      && c.tenantId === reply.tenant_id);
    if (!connection) throw new SendError(false, 'channel_guard_rejected');
    return uploadReplyImage(connection, reply, bytes, this.request);
  }
}
