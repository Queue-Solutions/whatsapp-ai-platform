import {z} from 'zod';
import type {WhatsAppConnection} from '../../config/whatsapp-connections';
import {boundedBody,downloadWhatsAppMedia,MediaTooLargeError} from '../whatsapp/media';

/**
 * Voice notes become text so the assistant can answer them like a typed message.
 * OpenAI's recommended high-accuracy speech-to-text model for recorded audio.
 * The audio is sent to OpenAI only for transcription; the platform never
 * stores or logs it. Only the transcript is kept, as the message text.
 */
export const TRANSCRIPTION_MODEL='gpt-transcribe';
/** About 4–6 minutes of a WhatsApp voice note; longer notes get a "please type or shorten" reply. */
export const MAX_TRANSCRIPTION_BYTES=768*1024;
/** The worker shares 60 seconds with classification and the answer. */
export const TRANSCRIPTION_TIMEOUT_MS=20000;
/** Language hints: Egyptian customers speak Arabic, sometimes mixed with English. */
export const TRANSCRIPTION_LANGUAGES=['ar','en'] as const;
const MAX_TRANSCRIPT_CHARS=16384;
const MAX_KEYWORDS=40;

export type VoiceIssue='unclear'|'too_long'|'unavailable';
export type TranscriptionResult={state:'text';text:string}|{state:VoiceIssue};
export interface Transcriber {transcribe(input:{tenantId:string;mediaId:string}):Promise<TranscriptionResult>}

/** OpenAI accepts these containers; WhatsApp voice notes are OGG/Opus. AAC and AMR are not accepted. */
const FILE_NAMES:Record<string,string>={'audio/ogg':'voice.ogg','audio/opus':'voice.ogg','audio/mpeg':'audio.mp3','audio/mp4':'audio.m4a'};
const CONTEXT='A customer voice note sent to a business on WhatsApp. Usually Egyptian Arabic, sometimes mixed with English words, '
  +'brand names, places, prices or phone numbers. Transcribe exactly what is said, in the original language and script. Do not translate, summarise or answer.';
const responseSchema=z.object({text:z.string()});

/** Keyword hints must be single-line, without angle brackets, or OpenAI rejects the request. */
export function transcriptionKeywords(values:Iterable<string>):string[]{
  const seen=new Set<string>();
  for(const value of values){
    const keyword=value.replace(/[<>\r\n\t]+/g,' ').replace(/\s+/g,' ').trim();
    if(keyword.length<2||keyword.length>60)continue;
    seen.add(keyword);if(seen.size>=MAX_KEYWORDS)break;
  }
  return [...seen];
}
/** Empty output, or output with no words or digits, means the note could not be understood. */
export function cleanTranscript(text:string):string|null{
  const clean=text.normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
  if(!/[\p{L}\p{N}]/u.test(clean))return null;
  return clean.slice(0,MAX_TRANSCRIPT_CHARS);
}

export class OpenAiTranscriber implements Transcriber {
  constructor(private key:string|undefined,private connection:WhatsAppConnection,
    /** Tenant-approved names (branches, areas) that help spell proper nouns correctly. */
    private hints:(tenantId:string)=>Promise<string[]>=async()=>[],
    private fetcher:typeof fetch=fetch,private timeoutMs=TRANSCRIPTION_TIMEOUT_MS){}
  async transcribe({tenantId,mediaId}:{tenantId:string;mediaId:string}):Promise<TranscriptionResult>{
    if(!this.key||tenantId!==this.connection.tenantId)return {state:'unavailable'};
    const deadline=Date.now()+this.timeoutMs;
    let media:{bytes:Buffer;mime:string};
    try{media=await downloadWhatsAppMedia(this.connection,mediaId,'audio',this.fetcher,{maxBytes:MAX_TRANSCRIPTION_BYTES});}
    catch(error){return {state:error instanceof MediaTooLargeError?'too_long':'unavailable'};}
    const name=FILE_NAMES[media.mime];
    if(!name)return {state:'unavailable'};
    let keywords:string[]=[];
    try{keywords=transcriptionKeywords(await this.hints(tenantId));}catch{/* Hints only improve spelling. */}
    // One retry for a passing provider error; a rejected keyword list is retried without keywords.
    for(let attempt=0;attempt<2;attempt++){
      const remaining=deadline-Date.now();
      if(remaining<2000)break;
      const outcome=await this.request(media,name,keywords,remaining);
      if(outcome.state==='text'||outcome.state==='unclear')return outcome;
      if(outcome.state==='rejected'&&keywords.length){keywords=[];continue;}
      if(outcome.state!=='retry')break;
    }
    return {state:'unavailable'};
  }
  private async request(media:{bytes:Buffer;mime:string},name:string,keywords:string[],timeout:number):Promise<TranscriptionResult|{state:'retry'|'rejected'}>{
    const form=new FormData();
    form.append('model',TRANSCRIPTION_MODEL);
    form.append('file',new Blob([new Uint8Array(media.bytes)],{type:media.mime}),name);
    for(const language of TRANSCRIPTION_LANGUAGES)form.append('languages[]',language);
    for(const keyword of keywords)form.append('keywords[]',keyword);
    form.append('prompt',CONTEXT);
    form.append('response_format','json');
    form.append('temperature','0');
    let response:Response;
    try{response=await this.fetcher('https://api.openai.com/v1/audio/transcriptions',{method:'POST',headers:{Authorization:`Bearer ${this.key}`},body:form,signal:AbortSignal.timeout(timeout),redirect:'error'});}
    catch{return {state:'unavailable'};}// A timeout leaves no time for another try.
    if(response.status===400)return {state:'rejected'};
    if(response.status===429||response.status>=500)return {state:'retry'};
    try{
      const text=cleanTranscript(responseSchema.parse(JSON.parse((await boundedBody(response,256*1024)).toString('utf8'))).text);
      return text?{state:'text',text}:{state:'unclear'};
    }catch{return {state:'unavailable'};}
  }
}
