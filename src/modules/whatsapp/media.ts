import {z} from 'zod';
import type {WhatsAppConnection} from '../../config/whatsapp-connections';

/**
 * Download one WhatsApp media file (a customer photo or voice note) from Meta.
 * The bearer token goes only to Meta's own media hosts, sizes are bounded, and
 * the bytes must match the declared type. Nothing is stored or logged.
 */
export type MediaKind='image'|'audio';
export class MediaTooLargeError extends Error {constructor(){super('Media too large');}}

/** Vercel functions cannot return more than 4.5 MB, so larger voice notes are not served. */
export const MAX_DASHBOARD_AUDIO_BYTES=4*1024*1024;
const MAX_IMAGE_BYTES=5*1024*1024;

const ascii=(bytes:Uint8Array,offset:number,text:string)=>[...text].every((c,i)=>bytes[offset+i]===c.charCodeAt(0));
const mpegFrame=(b:Uint8Array)=>b[0]===0xff&&(b[1]&0xe0)===0xe0;
const adtsFrame=(b:Uint8Array)=>b[0]===0xff&&(b[1]&0xf6)===0xf0;
/** WhatsApp's supported audio formats, recognised by their file signature rather than the declared type alone. */
const AUDIO_SIGNATURES:Record<string,(b:Uint8Array)=>boolean>={
  'audio/ogg':b=>ascii(b,0,'OggS'),
  'audio/opus':b=>ascii(b,0,'OggS'),
  'audio/mpeg':b=>ascii(b,0,'ID3')||mpegFrame(b),
  'audio/aac':b=>ascii(b,0,'ID3')||ascii(b,0,'ADIF')||adtsFrame(b),
  'audio/mp4':b=>ascii(b,4,'ftyp'),
  'audio/amr':b=>ascii(b,0,'#!AMR'),
};
export function audioMatches(bytes:Uint8Array,mime:string){return !!AUDIO_SIGNATURES[mime]?.(bytes);}

type Policy={types:readonly string[];maxBytes:number;verify:(bytes:Uint8Array,mime:string,header:string)=>boolean};
const POLICIES:Record<MediaKind,Policy>={
  image:{types:['image/jpeg','image/png','image/webp'],maxBytes:MAX_IMAGE_BYTES,verify:(_bytes,mime,header)=>header===mime},
  // Meta's media host may label audio generically, so the bytes themselves decide.
  audio:{types:Object.keys(AUDIO_SIGNATURES),maxBytes:MAX_DASHBOARD_AUDIO_BYTES,verify:(bytes,mime)=>audioMatches(bytes,mime)},
};
/** "audio/ogg; codecs=opus" → "audio/ogg". */
const baseType=(value:string|null|undefined)=>(value??'').split(';')[0].trim().toLowerCase();
const metadataSchema=z.object({url:z.url(),mime_type:z.string().max(200),file_size:z.number().int().positive()});

export async function boundedBody(response:Response,max:number):Promise<Buffer>{
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))>max)throw new Error('Content unavailable');
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)throw new Error('Content too large');chunks.push(value);}}finally{await reader.cancel();}
  return Buffer.concat(chunks);
}

/** maxBytes can only lower the kind's own limit (e.g. for transcription). */
export async function downloadWhatsAppMedia(connection:WhatsAppConnection,mediaId:string|undefined,kind:MediaKind,fetcher:typeof fetch=fetch,limits:{maxBytes?:number}={}):Promise<{bytes:Buffer;mime:string}>{
  if(!mediaId||!/^\d{1,100}$/.test(mediaId))throw new Error('Missing media');
  const policy={...POLICIES[kind],maxBytes:Math.min(POLICIES[kind].maxBytes,limits.maxBytes??Infinity)};
  const headers={Authorization:`Bearer ${connection.accessToken}`};
  const endpoint=`https://graph.facebook.com/${connection.graphVersion}/${mediaId}?phone_number_id=${connection.phoneNumberId}`;
  const response=await fetcher(endpoint,{headers,signal:AbortSignal.timeout(8000),redirect:'error'});
  const metadata=metadataSchema.parse(JSON.parse((await boundedBody(response,16384)).toString('utf8')));
  const mime=baseType(metadata.mime_type);
  if(!policy.types.includes(mime))throw new Error('Unsupported media type');
  if(metadata.file_size>policy.maxBytes)throw new MediaTooLargeError();
  const url=new URL(metadata.url);
  // Do not forward a bearer token to customer-controlled hosts or redirects.
  if(url.protocol!=='https:'||url.username||url.password||url.port||!(url.hostname==='lookaside.fbsbx.com'||url.hostname.endsWith('.fbcdn.net')))throw new Error('Invalid media host');
  const download=await fetcher(url,{headers,signal:AbortSignal.timeout(10000),redirect:'error'});
  const bytes=await boundedBody(download,policy.maxBytes);
  if(bytes.length!==metadata.file_size)throw new Error('Incomplete media');
  if(!policy.verify(bytes,mime,baseType(download.headers.get('content-type'))))throw new Error('Invalid media type');
  return {bytes,mime};
}
