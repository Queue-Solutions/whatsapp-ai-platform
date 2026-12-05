import {z} from 'zod';
import type {WhatsAppConnection} from '../../config/whatsapp-connections';
import type {MessageContext} from '../messaging/types';
import {boundedBody,downloadWhatsAppMedia} from '../whatsapp/media';
export const blockedCategories=['sexual','sexual/minors','harassment','harassment/threatening','hate','hate/threatening'] as const;
export type ModerationResult={state:'clear'|'flagged'|'unavailable';categories:string[]};
export interface ContentModerator {check(context:MessageContext):Promise<ModerationResult>}
const categoriesSchema=z.object(Object.fromEntries(blockedCategories.map(c=>[c,z.boolean()])));
const responseSchema=z.object({results:z.array(z.object({categories:categoriesSchema})).length(1)});
function localAbuseCategories(text:string|null|undefined):string[]{
  if(!text?.trim())return [];
  const normalized=text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[إأآ]/g,'ا');
  const arabic=normalized.replace(/[^\p{Script=Arabic}]+/gu,' ').replace(/\s+/g,' ').trim();
  return /(?:^|\s)ا\s*ح\s*ا+(?:\s|$)/u.test(arabic)||/(?:^|\s)(?:و\s*)?ك\s*س\s*(?:ا\s*)?م\s*ك\s*م?(?:\s|$)/u.test(arabic)?['harassment']:[];
}
/** Only selected abuse categories trigger a block. No raw provider response or media is logged or stored. */
export class OpenAiModerator implements ContentModerator {
  private connection:WhatsAppConnection;
  constructor(private key:string|undefined,connection:WhatsAppConnection,private fetcher:typeof fetch=fetch){this.connection=connection;}
  async check(context:MessageContext):Promise<ModerationResult>{
    // A transcribed voice note is checked like typed text.
    const transcribed=context.type==='audio'&&!!context.text?.trim();
    if(context.type!=='text'&&context.type!=='image'&&!transcribed)return {state:'clear',categories:[]};
    const localCategories=localAbuseCategories(context.text);
    if(localCategories.length)return {state:'flagged',categories:localCategories};
    try{
      if(!this.key)throw new Error('Moderation not configured');
      const input:Array<{type:'text';text:string}|{type:'image_url';image_url:{url:string}}>=[];
      if(context.text?.trim())input.push({type:'text',text:context.text});
      if(context.type==='image')input.push({type:'image_url',image_url:{url:await this.imageDataUrl(context.mediaId)}});
      if(!input.length)throw new Error('Empty moderation input');
      const response=await this.fetcher('https://api.openai.com/v1/moderations',{method:'POST',headers:{Authorization:`Bearer ${this.key}`,'Content-Type':'application/json'},
        body:JSON.stringify({model:'omni-moderation-latest',input}),signal:AbortSignal.timeout(12000),redirect:'error'});
      const result=responseSchema.parse(JSON.parse((await boundedBody(response,65536)).toString('utf8'))).results[0];
      const categories=blockedCategories.filter(c=>result.categories[c]);
      return {state:categories.length?'flagged':'clear',categories};
    }catch{return {state:'unavailable',categories:[]};}
  }
  private async imageDataUrl(mediaId:string|undefined){const {bytes,mime}=await this.image(mediaId);return `data:${mime};base64,${bytes.toString('base64')}`;}
  /** Download a customer photo; shared with the dashboard's photo viewer. */
  async image(mediaId:string|undefined):Promise<{bytes:Buffer;mime:string}>{return downloadWhatsAppMedia(this.connection,mediaId,'image',this.fetcher);}
}
