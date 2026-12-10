import type { AgentDecision } from '../ai/contracts';
export interface IncomingMessage {
  phoneNumberId: string;
  providerMessageId: string;
  from: string;
  mediaId?: string;
  userId?: string;
  username?: string;
  displayName?: string;
  occurredAt: string;
  type: string;
  text: string | null;
  /** The id of the list option or button the customer tapped. */
  replyId?: string;
}
export interface IdentityChange {
  phoneNumberId:string;
  providerMessageId:string;
  previousIdentifier:string;
  newPhone?:string;
  newUserId:string;
  occurredAt:string;
}
export interface OutboundEcho {
  phoneNumberId:string;
  providerMessageId:string;
  to:string;
  userId?:string;
  occurredAt:string;
  type:string;
  text:string|null;
  mediaId?:string;
}
export interface DeliveryStatus {
  phoneNumberId: string;
  providerMessageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  occurredAt: string;
  errorCode?: string;
}
export interface MessageJob {
  id: string;
  tenant_id: string;
  inbound_message_id: string;
  lease_token: string;
  automation_epoch?: number;
}
export interface PreparedReply {
  outbound_id: string;
  tenant_id?: string;
  phone_number_id: string;
  recipient: string;
  recipient_aliases?: string[];
  authorization_scope?: 'approved_recipient';
  body: string;
  /** Meta media id of an uploaded photo; the body becomes its optional caption. */
  image_id?: string;
  /** A WhatsApp list message (the satisfaction survey); the body is its text. */
  list?: import('../surveys/survey').SurveyList;
}
export interface MessageContext {
  mediaId?:string;
  /** The satisfaction rating this message (a tapped survey option) recorded. */
  surveyRating?:{score:number;language:'ar'|'en'};
  moderationState?:string;
  blocked?:boolean;
  followUp?: import('../ai/follow-up').FollowUpContext;
  requestKey?: string;
  eligible?: boolean;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  tenantId: string;
  conversationId: string;
  text: string | null;
  type: string;
  /** Why a voice note has no transcript, so the reply can say what to do. */
  voiceIssue?: import('../ai/transcription').VoiceIssue;
  /** Conversation language pinned by the AI strategy from the customer's own wording. */
  language?: 'ar'|'en';
}
export interface MessagingRepository {
  moderate?(job:MessageJob,result:import('../moderation/provider').ModerationResult):Promise<boolean>;
  /** Store a voice note's transcript as its text, under the job lease. */
  recordTranscript?(job:MessageJob,text:string):Promise<boolean>;
  isAllowedIdentity?(identifier:string,allowed:string[]):Promise<boolean>;
  updateIdentity?(change:IdentityChange):Promise<void>;
  ingestEcho?(echo:OutboundEcho):Promise<void>;
  ingest(message: IncomingMessage): Promise<void>;
  recordStatus(status: DeliveryStatus): Promise<void>;
  claim(): Promise<MessageJob | null>;
  context(job: MessageJob): Promise<MessageContext>;
  prepare(job: MessageJob, text: string): Promise<PreparedReply | null>;
  prepareDecision?(job: MessageJob, decision: AgentDecision): Promise<PreparedReply | null>;
  recover?(job: MessageJob, code: string): Promise<"pending" | "failed">;
  /** Drop this job's reply when a newer customer message arrived meanwhile (it is answered instead). True when dropped. */
  supersede?(job: MessageJob): Promise<boolean>;
  complete(job: MessageJob, providerMessageId: string): Promise<void>;
  fail(job: MessageJob, state: "failed" | "needs_review", code: string): Promise<void>;
}
export interface ReplyStrategy { reply(context: MessageContext): Promise<string | AgentDecision> }
export interface MessageSender { send(reply: PreparedReply): Promise<string> }
