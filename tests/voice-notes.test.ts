import {describe,expect,it,vi} from 'vitest';
import type {SupabaseClient} from '@supabase/supabase-js';
import {parseWebhook} from '../src/modules/whatsapp/parser';
import {downloadWhatsAppMedia,MediaTooLargeError,MAX_DASHBOARD_AUDIO_BYTES,audioMatches} from '../src/modules/whatsapp/media';
import {loadMessageMedia,handleDashboardMedia} from '../src/modules/admin/blacklist-image';
import type {WhatsAppConnection} from '../src/config/whatsapp-connections';

const tenant='11111111-1111-4111-8111-111111111111',otherTenant='22222222-2222-4222-8222-222222222222';
const secret='synthetic-secret-value-for-unit-tests';
const pilot:WhatsAppConnection={mode:'pilot',tenantId:tenant,appId:'123',phoneNumberId:'9100',appSecret:secret,verifyToken:secret,accessToken:secret,graphVersion:'v24.0',recipients:[],sendEnabled:true};
const ts=String(Math.floor(Date.now()/1000));
const enc=(text:string)=>[...text].map(c=>c.charCodeAt(0));
const samples={
  'audio/ogg':new Uint8Array([...enc('OggS'),0,2,0,0,1,2,3]),
  'audio/mpeg':new Uint8Array([...enc('ID3'),4,0,0,1,2]),
  'audio/aac':new Uint8Array([0xff,0xf1,0x50,0x80,1,2]),
  'audio/mp4':new Uint8Array([0,0,0,0x18,...enc('ftypM4A '),1,2]),
  'audio/amr':new Uint8Array([...enc('#!AMR\n'),1,2]),
} as const;

function inbound(message:Record<string,unknown>){
  return {object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:'9100'},
    contacts:[{wa_id:'201000000001',profile:{name:'Synthetic customer'}}],messages:[{from:'201000000001',id:'wamid.synthetic',timestamp:ts,...message}]}}]}]};
}

describe('voice notes in webhooks',()=>{
  it('keeps the media id of voice notes and audio files, inbound and from the WhatsApp Business app',()=>{
    for(const audio of [{id:'111',mime_type:'audio/ogg; codecs=opus',voice:true},{id:'222',mime_type:'audio/mpeg'}]){
      const [message]=parseWebhook(inbound({type:'audio',audio})).messages;
      expect(message).toMatchObject({type:'audio',mediaId:audio.id,text:null});
    }
    const echo=parseWebhook({object:'whatsapp_business_account',entry:[{changes:[{field:'smb_message_echoes',value:{metadata:{phone_number_id:'9100'},
      message_echoes:[{to:'201000000001',id:'echo',timestamp:ts,type:'audio',audio:{id:'333',voice:true}}]}}]}]}).echoes[0];
    expect(echo).toMatchObject({type:'audio',mediaId:'333',text:null});
  });
  it('still records a voice note whose media details are malformed, without a playable id',()=>{
    for(const audio of [{id:'../../evil'},{id:42},'not-an-object',undefined]){
      const [message]=parseWebhook(inbound({type:'audio',audio})).messages;
      expect(message).toMatchObject({type:'audio',text:null});expect(message.mediaId).toBeUndefined();
    }
  });
  it('never takes a media id from a different field than the message type',()=>{
    expect(parseWebhook(inbound({type:'text',text:{body:'hi'},audio:{id:'111'}})).messages[0].mediaId).toBeUndefined();
    expect(parseWebhook(inbound({type:'audio',image:{id:'111'}})).messages[0].mediaId).toBeUndefined();
  });
});

function meta(metadata:Record<string,unknown>,bytes:Uint8Array,contentType='application/octet-stream'){
  return vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(new Response(new Uint8Array(bytes),{headers:{'Content-Type':contentType}}));
}
const url='https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1';

describe('voice note download',()=>{
  it('serves every WhatsApp audio format by its file signature, even when Meta labels it generically',async()=>{
    for(const [mime,bytes] of Object.entries(samples)){
      const fetcher=meta({url,mime_type:mime==='audio/ogg'?'audio/ogg; codecs=opus':mime,file_size:bytes.length},bytes);
      expect(await downloadWhatsAppMedia(pilot,'123',"audio",fetcher)).toMatchObject({mime});
      // The token goes to Meta only.
      for(const [target] of fetcher.mock.calls)expect(new URL(String(target)).hostname).toMatch(/(^graph\.facebook\.com|^lookaside\.fbsbx\.com)$/);
    }
  });
  it('rejects bytes that do not match the declared format, unsupported types, partial files and other hosts',async()=>{
    for(const [metadata,bytes] of [
      [{url,mime_type:'audio/ogg',file_size:6},new Uint8Array([1,2,3,4,5,6])],
      [{url,mime_type:'audio/mp4',file_size:samples['audio/ogg'].length},samples['audio/ogg']],
      [{url,mime_type:'text/html',file_size:4},new Uint8Array(enc('OggS'))],
      [{url,mime_type:'audio/ogg',file_size:999},samples['audio/ogg']],
      [{url:'https://attacker.example/voice',mime_type:'audio/ogg',file_size:samples['audio/ogg'].length},samples['audio/ogg']],
      [{url:'http://lookaside.fbsbx.com/x',mime_type:'audio/ogg',file_size:samples['audio/ogg'].length},samples['audio/ogg']],
    ] as const){
      const fetcher=meta(metadata,bytes);
      await expect(downloadWhatsAppMedia(pilot,'123','audio',fetcher)).rejects.toThrow();
      if(!String(metadata.url).startsWith('https://lookaside'))expect(fetcher).toHaveBeenCalledTimes(1);
    }
    await expect(downloadWhatsAppMedia(pilot,'../1','audio',vi.fn())).rejects.toThrow();
  });
  it('reports a voice note too large to serve without downloading it',async()=>{
    const fetcher=meta({url,mime_type:'audio/ogg',file_size:MAX_DASHBOARD_AUDIO_BYTES+1},samples['audio/ogg']);
    await expect(downloadWhatsAppMedia(pilot,'123','audio',fetcher)).rejects.toBeInstanceOf(MediaTooLargeError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('keeps photos and voice notes apart',async()=>{
    expect(audioMatches(new Uint8Array([0xff,0xd8,0xff,0xe0]),'audio/ogg')).toBe(false);
    await expect(downloadWhatsAppMedia(pilot,'123','image',meta({url,mime_type:'audio/ogg',file_size:samples['audio/ogg'].length},samples['audio/ogg'],'audio/ogg'))).rejects.toThrow();
    await expect(downloadWhatsAppMedia(pilot,'123','audio',meta({url,mime_type:'image/jpeg',file_size:4},new Uint8Array([0xff,0xd8,0xff,0xe0]),'image/jpeg'))).rejects.toThrow();
  });
});

describe('inbox voice note playback',()=>{
  function userClient(message:Record<string,unknown>|null,channel:Record<string,unknown>|null={phone_number_id:'9100',mode:'pilot'}){
    const query=(result:unknown)=>{const chain:Record<string,unknown>={};for(const key of ['select','eq'])chain[key]=vi.fn(()=>chain);chain.maybeSingle=vi.fn(async()=>({data:result,error:null}));chain.single=vi.fn(async()=>({data:result,error:result?null:{message:'not found'}}));return chain;};
    return {from:vi.fn((table:string)=>query(table==='messages'?message:channel))} as unknown as SupabaseClient;
  }
  const voice={tenant_id:tenant,media_id:'123',channel_id:'ch',message_type:'audio'};
  it('plays a voice note from a conversation the member can read',async()=>{
    const bytes=samples['audio/ogg'];
    expect(await loadMessageMedia(userClient(voice),'id',pilot,meta({url,mime_type:'audio/ogg',file_size:bytes.length},bytes))).toMatchObject({mime:'audio/ogg'});
  });
  it('returns nothing for another tenant, an unreadable message, a voice note without media or an unsupported type',async()=>{
    const fetcher=vi.fn<typeof fetch>();
    for(const message of [null,{...voice,tenant_id:otherTenant},{...voice,media_id:null},{...voice,message_type:'video'},{...voice,message_type:'text'}]){
      expect(await loadMessageMedia(userClient(message),'id',pilot,fetcher)).toBeNull();
    }
    expect(await loadMessageMedia(userClient(voice,{phone_number_id:'9999',mode:'pilot'}),'id',pilot,fetcher)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('serves audio only to a verified session, privately, and says when a note is too long',async()=>{
    const id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const request=(auth=true)=>new Request(`https://test/api/dashboard/message-media?message=${id}`,{headers:auth?{Authorization:'Bearer fake-test-session'}:{}});
    const load=vi.fn(async()=>({bytes:new Uint8Array(samples['audio/ogg']),mime:'audio/ogg'}));
    expect((await handleDashboardMedia(request(false),{authenticate:async()=>true,load})).status).toBe(401);
    expect((await handleDashboardMedia(request(),{authenticate:async()=>false,load})).status).toBe(401);expect(load).not.toHaveBeenCalled();
    const response=await handleDashboardMedia(request(),{authenticate:async()=>true,load});
    expect(response.status).toBe(200);expect(response.headers.get('content-type')).toBe('audio/ogg');expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await handleDashboardMedia(request(),{authenticate:async()=>true,load:async()=>{throw new MediaTooLargeError();}})).status).toBe(413);
    expect((await handleDashboardMedia(request(),{authenticate:async()=>true,load:async()=>{throw new Error('expired');}})).status).toBe(404);
  });
});
