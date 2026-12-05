import {describe,expect,it,vi} from 'vitest';
import type {SupabaseClient} from '@supabase/supabase-js';
import {handleManualImageReply,type ManualImageReplyRepository,type ImageReplySender} from '../src/modules/admin/manual-image-reply';
import {MetaMessageSender,SendError,uploadReplyImage,replyImageType,MAX_REPLY_IMAGE_BYTES} from '../src/modules/whatsapp/sender';
import {loadMessageMedia,handleDashboardMedia} from '../src/modules/admin/blacklist-image';
import type {WhatsAppConnection} from '../src/config/whatsapp-connections';
import type {PreparedReply} from '../src/modules/messaging/types';

const tenant='11111111-1111-4111-8111-111111111111',owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const conversationId='cccccccc-cccc-4ccc-8ccc-cccccccccccc',requestId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const secret='synthetic-secret-value-for-unit-tests';
const pilot:WhatsAppConnection={mode:'pilot',tenantId:tenant,appId:'123',phoneNumberId:'9100',appSecret:secret,verifyToken:secret,accessToken:secret,graphVersion:'v24.0',recipients:[],sendEnabled:true};
const jpeg=new Uint8Array([0xff,0xd8,0xff,0xe0,1,2,3,4]),png=new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2]);
const prepared:PreparedReply={tenant_id:tenant,outbound_id:'out',phone_number_id:'9100',recipient:'201000000001',body:'Synthetic caption',authorization_scope:'approved_recipient'};

function upload(fields:{conversationId?:string;requestId?:string;caption?:string;bytes?:Uint8Array|null}={},auth=true){
  const form=new FormData();
  form.append('conversationId',fields.conversationId??conversationId);form.append('requestId',fields.requestId??requestId);form.append('caption',fields.caption??'Synthetic caption');
  if(fields.bytes!==null)form.append('image',new Blob([new Uint8Array(fields.bytes??jpeg)]),'photo');
  return new Request('https://test/api/dashboard/reply-image',{method:'POST',headers:auth?{Authorization:'Bearer fake-test-session'}:{},body:form});
}
function harness(overrides:Partial<ManualImageReplyRepository>={},sender:Partial<ImageReplySender>={}){
  const repository:ManualImageReplyRepository={prepare:vi.fn(async()=>({state:'new' as const,reply:prepared})),attachMedia:vi.fn(async()=>{}),finish:vi.fn(async()=>{}),...overrides};
  const imageSender={upload:vi.fn(async()=>'555000111'),send:vi.fn(async()=>'wamid.synthetic'),...sender} as ImageReplySender;
  return {repository,sender:imageSender,services:vi.fn(()=>({repository,sender:imageSender}))};
}

describe('staff photo reply HTTP boundary',()=>{
  it('verifies the session before reading the upload or building privileged services',async()=>{
    const h=harness(),authenticate=vi.fn(async()=>owner);
    expect((await handleManualImageReply(upload({},false),{authenticate,services:h.services})).status).toBe(401);
    expect(authenticate).not.toHaveBeenCalled();
    expect((await handleManualImageReply(upload(),{authenticate:async()=>null,services:h.services})).status).toBe(401);
    expect(h.services).not.toHaveBeenCalled();
  });
  it.each([
    ['text renamed as a photo',{bytes:new TextEncoder().encode('not really an image')}],
    ['an HTML file',{bytes:new TextEncoder().encode('<html><script>x</script>')}],
    ['a missing file',{bytes:null}],
    ['a forged conversation id',{conversationId:'not-a-uuid'}],
    ['an over-long caption',{caption:'x'.repeat(1025)}],
  ])('rejects %s before any database or Meta call',async(_label,fields)=>{
    const h=harness(),response=await handleManualImageReply(upload(fields),{authenticate:async()=>owner,services:h.services});
    expect(response.status).toBe(400);expect(h.services).not.toHaveBeenCalled();
  });
  it('rejects an oversized upload by its declared length',async()=>{
    const h=harness(),request=new Request('https://test/api/dashboard/reply-image',{method:'POST',headers:{Authorization:'Bearer fake-test-session','content-length':String(MAX_REPLY_IMAGE_BYTES+200000)},body:'x'});
    expect((await handleManualImageReply(request,{authenticate:async()=>owner,services:h.services})).status).toBe(413);expect(h.services).not.toHaveBeenCalled();
  });
  it('uploads nothing when the database guard refuses the reply',async()=>{
    const h=harness({prepare:vi.fn().mockRejectedValue(new Error('Test guard rejected'))});
    const response=await handleManualImageReply(upload(),{authenticate:async()=>owner,services:h.services});
    expect(response.status).toBe(409);expect(h.sender.upload).not.toHaveBeenCalled();expect(h.sender.send).not.toHaveBeenCalled();
  });
  it('never re-uploads or resends an existing durable request',async()=>{
    for(const state of ['sending','sent','failed','needs_review'] as const){
      const h=harness({prepare:vi.fn(async()=>({state}))});
      expect(await (await handleManualImageReply(upload(),{authenticate:async()=>owner,services:h.services})).json()).toEqual({state});
      expect(h.sender.upload).not.toHaveBeenCalled();expect(h.sender.send).not.toHaveBeenCalled();
    }
  });
  it('treats a failed upload or media attachment as a definite non-send',async()=>{
    for(const h of [harness({},{upload:vi.fn().mockRejectedValue(new SendError(false,'media_upload_http_400'))}),harness({attachMedia:vi.fn().mockRejectedValue(new Error('db'))})]){
      const response=await handleManualImageReply(upload(),{authenticate:async()=>owner,services:h.services});
      expect(await response.json()).toEqual({state:'failed'});expect(h.sender.send).not.toHaveBeenCalled();
      expect(h.repository.finish).toHaveBeenCalledWith(requestId,'failed',null,expect.any(String));
    }
  });
  it('records an uncertain send for review and never retries it',async()=>{
    for(const error of [new SendError(true,'network_outcome_unknown'),new Error('private provider detail')]){
      const h=harness({},{send:vi.fn().mockRejectedValue(error)});
      expect(await (await handleManualImageReply(upload(),{authenticate:async()=>owner,services:h.services})).json()).toEqual({state:'needs_review'});
      expect(h.sender.send).toHaveBeenCalledOnce();expect(h.repository.finish).toHaveBeenCalledWith(requestId,'needs_review',null,expect.any(String));
    }
  });
  it.each([['JPEG',jpeg],['PNG',png]])('uploads, attaches and sends a %s photo with its caption',async(_label,bytes)=>{
    const h=harness(),response=await handleManualImageReply(upload({bytes}),{authenticate:async()=>owner,services:h.services});
    expect(await response.json()).toEqual({state:'sent'});
    expect(h.repository.prepare).toHaveBeenCalledWith(owner,{conversationId,requestId,caption:'Synthetic caption'});
    expect(h.sender.upload).toHaveBeenCalledWith(prepared,bytes);expect(h.repository.attachMedia).toHaveBeenCalledWith(requestId,'555000111');
    expect(h.sender.send).toHaveBeenCalledWith({...prepared,image_id:'555000111'});
    expect(h.repository.finish).toHaveBeenCalledWith(requestId,'sent','wamid.synthetic',null);
  });
});

describe('WhatsApp photo transport',()=>{
  it('detects photo types by file signature only',()=>{
    expect(replyImageType(jpeg)).toBe('image/jpeg');expect(replyImageType(png)).toBe('image/png');
    for(const bytes of [new Uint8Array(),new TextEncoder().encode('GIF89a'),new TextEncoder().encode('RIFF....WEBP')])expect(replyImageType(bytes)).toBeNull();
  });
  it('sends an approved photo by media id, with or without a caption, through the same recipient guard',async()=>{
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json({messages:[{id:'wamid.photo'}]}));
    const authorize=vi.fn(async()=>true),sender=new MetaMessageSender(pilot,fetcher,authorize);
    expect(await sender.send({...prepared,image_id:'555000111'})).toBe('wamid.photo');
    expect(JSON.parse((fetcher.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({type:'image',image:{id:'555000111',caption:'Synthetic caption'},to:'201000000001'});
    await sender.send({...prepared,body:'',image_id:'555000111'});
    expect(JSON.parse((fetcher.mock.calls[1][1] as RequestInit).body as string).image).toEqual({id:'555000111'});
    authorize.mockResolvedValue(false);
    await expect(sender.send({...prepared,image_id:'555000111'})).rejects.toMatchObject({ambiguous:false,code:'pilot_guard_rejected'});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('uploads only through the configured channel and returns Meta’s media id',async()=>{
    const fetcher=vi.fn().mockResolvedValue(Response.json({id:'555000111'}));
    expect(await uploadReplyImage(pilot,prepared,jpeg,fetcher)).toBe('555000111');
    const [url,init]=fetcher.mock.calls[0];
    expect(String(url)).toBe('https://graph.facebook.com/v24.0/9100/media');
    expect((init.body as FormData).get('messaging_product')).toBe('whatsapp');expect((init.body as FormData).get('type')).toBe('image/jpeg');
  });
  it('refuses a mismatched or disabled channel, an invalid file, or a bad Meta response without retrying',async()=>{
    const fetcher=vi.fn();
    for(const [connection,reply,bytes] of [
      [{...pilot,sendEnabled:false},prepared,jpeg],[pilot,{...prepared,tenant_id:'22222222-2222-4222-8222-222222222222'},jpeg],
      [pilot,{...prepared,phone_number_id:'9999'},jpeg],[pilot,prepared,new TextEncoder().encode('nope')],
    ] as const)await expect(uploadReplyImage(connection,reply,bytes,fetcher)).rejects.toMatchObject({ambiguous:false});
    expect(fetcher).not.toHaveBeenCalled();
    for(const response of [new Response('',{status:500}),Response.json({id:'../../evil'}),new Response('<html>',{status:200})]){
      await expect(uploadReplyImage(pilot,prepared,jpeg,vi.fn().mockResolvedValue(response))).rejects.toMatchObject({ambiguous:false});
    }
  });
});

describe('inbox photo viewing',()=>{
  function userClient(message:Record<string,unknown>|null,channel:Record<string,unknown>|null={phone_number_id:'9100',mode:'pilot'}){
    const query=(result:unknown)=>{const chain:Record<string,unknown>={};for(const key of ['select','eq'])chain[key]=vi.fn(()=>chain);chain.maybeSingle=vi.fn(async()=>({data:result,error:null}));chain.single=vi.fn(async()=>({data:result,error:result?null:{message:'not found'}}));return chain;};
    const from=vi.fn((table:string)=>query(table==='messages'?message:channel));
    return {db:{from} as unknown as SupabaseClient,from};
  }
  it('returns nothing for a message the member cannot read, a non-photo, or a photo without media',async()=>{
    for(const message of [null,{tenant_id:tenant,media_id:'1',channel_id:'ch',message_type:'text'},{tenant_id:tenant,media_id:null,channel_id:'ch',message_type:'image'}]){
      expect(await loadMessageMedia(userClient(message).db,'id',pilot)).toBeNull();
    }
    expect(await loadMessageMedia(userClient({tenant_id:'22222222-2222-4222-8222-222222222222',media_id:'1',channel_id:'ch',message_type:'image'}).db,'id',pilot)).toBeNull();
  });
  it('serves images only to a verified session, privately and uncached',async()=>{
    const id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',load=vi.fn(async()=>({bytes:new Uint8Array(jpeg),mime:'image/jpeg'}));
    const request=(auth=true)=>new Request(`https://test/api/dashboard/message-media?message=${id}`,{headers:auth?{Authorization:'Bearer fake-test-session'}:{}});
    expect((await handleDashboardMedia(request(false),{authenticate:async()=>true,load})).status).toBe(401);
    expect((await handleDashboardMedia(request(),{authenticate:async()=>false,load})).status).toBe(401);expect(load).not.toHaveBeenCalled();
    const response=await handleDashboardMedia(request(),{authenticate:async()=>true,load});
    expect(response.status).toBe(200);expect(response.headers.get('content-type')).toBe('image/jpeg');expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await handleDashboardMedia(request(),{authenticate:async()=>true,load:async()=>null})).status).toBe(404);
  });
});
