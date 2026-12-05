import {describe,expect,it,vi} from 'vitest';
import {OpenAiTranscriber,TRANSCRIPTION_MODEL,MAX_TRANSCRIPTION_BYTES,cleanTranscript,transcriptionKeywords,type Transcriber} from '../src/modules/ai/transcription';
import {processIncomingMessage} from '../src/modules/messaging/process-incoming-message';
import {GroundedStrategy} from '../src/modules/ai/grounded-strategy';
import {OpenAiModerator} from '../src/modules/moderation/provider';
import type {WhatsAppConnection} from '../src/config/whatsapp-connections';
import type {MessageContext,MessageJob,MessagingRepository,PreparedReply} from '../src/modules/messaging/types';
import type {IntentDecision} from '../src/modules/ai/intent-classification';

const tenant='11111111-1111-4111-8111-111111111111';
const secret='synthetic-secret-value-for-unit-tests';
const pilot:WhatsAppConnection={mode:'pilot',tenantId:tenant,appId:'123',phoneNumberId:'9100',appSecret:secret,verifyToken:secret,accessToken:secret,graphVersion:'v24.0',recipients:[],sendEnabled:true};
const key='sk-synthetic-openai-key-for-tests';
const ogg=new Uint8Array([...[...'OggS'].map(c=>c.charCodeAt(0)),0,2,0,0,1,2,3,4]);
const mediaUrl='https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1';

/** Meta metadata + download, then the queued OpenAI responses. */
function provider(openai:Response[],metadata:Record<string,unknown>={url:mediaUrl,mime_type:'audio/ogg; codecs=opus',file_size:ogg.length},bytes:Uint8Array=ogg){
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(new Response(new Uint8Array(bytes),{headers:{'Content-Type':'application/octet-stream'}}));
  for(const response of openai)fetcher.mockResolvedValueOnce(response);
  return fetcher;
}
const openaiCalls=(fetcher:ReturnType<typeof vi.fn<typeof fetch>>)=>fetcher.mock.calls.filter(([url])=>String(url).startsWith('https://api.openai.com/'));
const form=(call:Parameters<typeof fetch>)=>call[1]!.body as FormData;

describe('voice note transcription',()=>{
  it('sends the voice note to the high-accuracy model with Arabic and English hints and tenant place names',async()=>{
    const fetcher=provider([Response.json({text:'  عاوز أعرف مواعيد فرع   كوربة  ',usage:{type:'tokens',input_tokens:10,output_tokens:5,total_tokens:15}})]);
    const transcriber=new OpenAiTranscriber(key,pilot,async()=>['IRAM Korba','TJH City stars','bad<name>'],fetcher);
    expect(await transcriber.transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'text',text:'عاوز أعرف مواعيد فرع كوربة'});
    const [call]=openaiCalls(fetcher);const body=form(call);
    expect(String(call[0])).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(body.get('model')).toBe(TRANSCRIPTION_MODEL);expect(TRANSCRIPTION_MODEL).toBe('gpt-transcribe');
    expect(body.getAll('languages[]')).toEqual(['ar','en']);expect(body.get('language')).toBeNull();
    expect(body.getAll('keywords[]')).toEqual(['IRAM Korba','TJH City stars','bad name']);
    expect(String(body.get('prompt'))).toMatch(/Egyptian Arabic/);
    expect((body.get('file') as File).name).toBe('voice.ogg');
    // Meta's token goes only to Meta; OpenAI's key only to OpenAI.
    for(const [url,init] of fetcher.mock.calls){
      const auth=String((init?.headers as Record<string,string>|undefined)?.Authorization??'');
      if(String(url).startsWith('https://api.openai.com/'))expect(auth).toBe(`Bearer ${key}`);else expect(auth).toBe(`Bearer ${secret}`);
    }
  });
  it('asks for a shorter note without sending an over-long one to OpenAI',async()=>{
    const fetcher=provider([],{url:mediaUrl,mime_type:'audio/ogg',file_size:MAX_TRANSCRIPTION_BYTES+1});
    expect(await new OpenAiTranscriber(key,pilot,undefined,fetcher).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'too_long'});
    expect(openaiCalls(fetcher)).toHaveLength(0);
  });
  it('reports formats OpenAI does not accept, missing configuration and another tenant as unavailable without calling OpenAI',async()=>{
    const aac=new Uint8Array([0xff,0xf1,0x50,0x80,1,2]);
    const fetcher=provider([],{url:mediaUrl,mime_type:'audio/aac',file_size:aac.length},aac);
    expect(await new OpenAiTranscriber(key,pilot,undefined,fetcher).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'unavailable'});
    expect(openaiCalls(fetcher)).toHaveLength(0);
    const unused=vi.fn<typeof fetch>();
    expect(await new OpenAiTranscriber(undefined,pilot,undefined,unused).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'unavailable'});
    expect(await new OpenAiTranscriber(key,pilot,undefined,unused).transcribe({tenantId:'22222222-2222-4222-8222-222222222222',mediaId:'123'})).toEqual({state:'unavailable'});
    expect(unused).not.toHaveBeenCalled();
  });
  it('treats silence, noise and punctuation-only output as unclear',async()=>{
    for(const text of ['','   ','...','؟؟ ، .','\u0000\u0007']){
      const fetcher=provider([Response.json({text})]);
      expect(await new OpenAiTranscriber(key,pilot,undefined,fetcher).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'unclear'});
    }
  });
  it('retries a passing provider error once, and a rejected keyword list without keywords',async()=>{
    for(const status of [500,503,429]){
      const fetcher=provider([new Response('',{status}),Response.json({text:'Hello'})]);
      expect(await new OpenAiTranscriber(key,pilot,undefined,fetcher).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'text',text:'Hello'});
      expect(openaiCalls(fetcher)).toHaveLength(2);
    }
    const rejected=provider([new Response('',{status:400}),Response.json({text:'السلام عليكم'})]);
    expect(await new OpenAiTranscriber(key,pilot,async()=>['IRAM Arkan'],rejected).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'text',text:'السلام عليكم'});
    const calls=openaiCalls(rejected);expect(form(calls[0]).getAll('keywords[]')).toEqual(['IRAM Arkan']);expect(form(calls[1]).getAll('keywords[]')).toEqual([]);
  });
  it('gives up after repeated failures, a rejection without keywords, a timeout or a malformed answer',async()=>{
    const cases:Array<[Response[],number]>=[[[new Response('',{status:500}),new Response('',{status:500})],2],[[new Response('',{status:400})],1],[[new Response('<html>')],1],[[Response.json({transcript:'x'})],1]];
    for(const [responses,count] of cases){
      const fetcher=provider(responses);
      expect(await new OpenAiTranscriber(key,pilot,undefined,fetcher).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'unavailable'});
      expect(openaiCalls(fetcher)).toHaveLength(count);
    }
    const timeout=provider([]);timeout.mockRejectedValueOnce(new DOMException('timed out','TimeoutError'));
    expect(await new OpenAiTranscriber(key,pilot,undefined,timeout).transcribe({tenantId:tenant,mediaId:'123'})).toEqual({state:'unavailable'});
    // A timeout uses up the time budget, so it is not retried.
    expect(openaiCalls(timeout)).toHaveLength(1);
  });
  it('still transcribes when place-name hints cannot be loaded',async()=>{
    const fetcher=provider([Response.json({text:'Where is your nearest branch?'})]);
    expect(await new OpenAiTranscriber(key,pilot,async()=>{throw new Error('db');},fetcher).transcribe({tenantId:tenant,mediaId:'123'})).toMatchObject({state:'text'});
    expect(form(openaiCalls(fetcher)[0]).getAll('keywords[]')).toEqual([]);
  });
  it('cleans keywords and transcripts generically',()=>{
    expect(transcriptionKeywords(['  IRAM\nNox ','x','<b>','IRAM Nox','a'.repeat(61),...Array.from({length:60},(_,i)=>`Branch ${i}`)])).toHaveLength(40);
    expect(transcriptionKeywords(['  IRAM\nNox ','IRAM Nox'])).toEqual(['IRAM Nox']);
    expect(cleanTranscript('٣٠٠٠ جنيه')).toBe('٣٠٠٠ جنيه');expect(cleanTranscript('Hi\n\n\n\nthere')).toBe('Hi\n\nthere');
    expect(cleanTranscript('ok'.repeat(20000))!.length).toBe(16384);
  });
});

const job:MessageJob={id:'job',tenant_id:tenant,inbound_message_id:'msg',lease_token:'lease',automation_epoch:1};
const voice:MessageContext={tenantId:tenant,conversationId:'chat',type:'audio',text:null,mediaId:'123',eligible:true,history:[],moderationState:'pending'};
function pipeline(context:MessageContext,transcriber:Transcriber){
  const recordTranscript=vi.fn(async()=>true),moderate=vi.fn(async()=>true);
  const reply:PreparedReply={outbound_id:'out',phone_number_id:'9100',recipient:'201000000001',body:'ok'};
  const repository={context:vi.fn(async()=>context),recordTranscript,moderate,prepare:vi.fn(async()=>reply),prepareDecision:vi.fn(async()=>reply),
    complete:vi.fn(),fail:vi.fn(),ingest:vi.fn(),recordStatus:vi.fn(),claim:vi.fn()} as unknown as MessagingRepository;
  const strategy={reply:vi.fn<(context:MessageContext)=>Promise<string>>(async()=>'answer')};
  const check=vi.fn<(context:MessageContext)=>Promise<{state:'clear';categories:string[]}>>(async()=>({state:'clear',categories:[]}));
  return {repository,recordTranscript,moderate,strategy,check,run:()=>processIncomingMessage(job,{repository,sender:{send:vi.fn(async()=>'wamid.out')},strategy,moderator:{check},transcriber})};
}

describe('voice notes in the reply pipeline',()=>{
  it('stores the transcript, moderates it and answers it as the customer’s words',async()=>{
    const transcribe=vi.fn(async()=>({state:'text' as const,text:'عاوز أعرف أقرب فرع'}));
    const p=pipeline(voice,{transcribe});
    expect(await p.run()).toBe('sent');
    expect(transcribe).toHaveBeenCalledWith({tenantId:tenant,mediaId:'123'});
    expect(p.recordTranscript).toHaveBeenCalledWith(job,'عاوز أعرف أقرب فرع');
    expect(p.check.mock.calls[0][0]).toMatchObject({type:'audio',text:'عاوز أعرف أقرب فرع'});
    expect(p.strategy.reply.mock.calls[0][0]).toMatchObject({type:'audio',text:'عاوز أعرف أقرب فرع'});
    expect(p.recordTranscript.mock.invocationCallOrder[0]).toBeLessThan(p.moderate.mock.invocationCallOrder[0]);
  });
  it('never transcribes when the assistant would not answer, for blocked customers, or twice for a recovered job',async()=>{
    for(const context of [{...voice,eligible:false},{...voice,eligible:undefined},{...voice,blocked:true},{...voice,text:'already transcribed'},{...voice,type:'image'}]){
      const transcribe=vi.fn(async()=>({state:'text' as const,text:'x'}));
      const p=pipeline(context,{transcribe});await p.run();
      expect(transcribe).not.toHaveBeenCalled();expect(p.recordTranscript).not.toHaveBeenCalled();
    }
  });
  it('passes the reason to the reply when a note cannot be transcribed, and stores nothing',async()=>{
    for(const state of ['unclear','too_long','unavailable'] as const){
      const p=pipeline(voice,{transcribe:async()=>({state})});
      expect(await p.run()).toBe('sent');
      expect(p.recordTranscript).not.toHaveBeenCalled();
      expect(p.strategy.reply.mock.calls[0][0]).toMatchObject({text:null,voiceIssue:state});
    }
    const missing=vi.fn(async()=>({state:'text' as const,text:'x'}));
    const p=pipeline({...voice,mediaId:undefined},{transcribe:missing});await p.run();
    expect(missing).not.toHaveBeenCalled();expect(p.strategy.reply.mock.calls[0][0]).toMatchObject({voiceIssue:'unavailable'});
  });
  it('sends nothing when the transcript cannot be stored under the job lease',async()=>{
    const p=pipeline(voice,{transcribe:async()=>({state:'text',text:'hello'})});
    p.recordTranscript.mockRejectedValueOnce(new Error('Invalid job lease'));
    await expect(p.run()).rejects.toThrow();
    expect(p.strategy.reply).not.toHaveBeenCalled();
  });
  it('moderates a transcript like typed text',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({results:[{categories:{sexual:false,'sexual/minors':false,harassment:true,'harassment/threatening':false,hate:false,'hate/threatening':false}}]}));
    const moderator=new OpenAiModerator(key,pilot,fetcher);
    expect(await moderator.check({...voice,text:'synthetic abusive words'})).toEqual({state:'flagged',categories:['harassment']});
    expect(JSON.parse(String(fetcher.mock.calls[0][1]!.body)).input).toEqual([{type:'text',text:'synthetic abusive words'}]);
    expect(await moderator.check(voice)).toEqual({state:'clear',categories:[]});
  });
});

function intent(partial:Partial<IntentDecision>):IntentDecision {
  return {intent:'business_question',confidence:.98,language:'ar',product:'unknown',branchMode:'none',branchDetail:'none',branchLabels:[],
    originEvidence:'',originQuery:'',normalizedQuery:'',analyticsTopic:'',summary:'',risk:'none',contactName:'',repeatFollowup:false,...partial} as IntentDecision;
}
function strategy(decision?:IntentDecision){
  const complete=vi.fn(),classifyIntent=vi.fn(async()=>({decision:decision!,input:100,output:20}));
  const ledger={reserve:vi.fn(async()=>({status:'new' as const,id:'reservation'})),finish:vi.fn()};
  return {complete,classifyIntent,strategy:new GroundedStrategy(async()=>[],ledger,decision?{complete,classifyIntent}:{complete})};
}
const base:MessageContext={tenantId:tenant,conversationId:'chat',requestKey:'message:1',type:'text',text:'',history:[],eligible:true};

describe('answering voice notes',()=>{
  it('answers a transcript exactly as it would answer the same words typed',async()=>{
    for(const text of ['السلام عليكم','شكرا جدا','Hello','thank you']){
      const typed=await strategy().strategy.reply({...base,text});
      const spoken=await strategy().strategy.reply({...base,type:'audio',text,mediaId:'123'});
      expect(spoken).toEqual(typed);expect(spoken).not.toMatchObject({reason:'unsupported_message'});
    }
  });
  it('sends a transcribed question through intent classification, not the voice-note apology',async()=>{
    const s=strategy(intent({intent:'business_question'}));
    const result=await s.strategy.reply({...base,type:'audio',text:'عاوز أعرف بتشتغلوا لحد الساعة كام',mediaId:'123'});
    expect(s.classifyIntent).toHaveBeenCalled();expect(result).not.toMatchObject({reason:'unsupported_message'});
  });
  it('explains what to do when a note was unclear, too long or could not be processed, in the customer’s language',async()=>{
    const arabicHistory=[{role:'user' as const,content:'عاوز اعرف الفروع'}];
    const expected={unclear:['بوضوح','clearly'],too_long:['أقصر','shorter'],unavailable:['الآن','just now']} as const;
    for(const [issue,[ar,en]] of Object.entries(expected) as Array<[keyof typeof expected,readonly [string,string]]>){
      const arabic=await strategy().strategy.reply({...base,type:'audio',text:null,voiceIssue:issue,history:arabicHistory});
      expect(arabic).toMatchObject({action:'clarify',reason:'unsupported_message'});expect(arabic.text).toContain(ar);expect(arabic.text).not.toMatch(/[a-z]{3,}/i);
      const english=await strategy().strategy.reply({...base,type:'audio',text:null,voiceIssue:issue,history:[{role:'user',content:'Hello, where are you?'}]});
      expect(english.text).toContain(en);
      const first=await strategy().strategy.reply({...base,type:'audio',text:null,voiceIssue:issue});
      expect(first.text).toContain(ar);expect(first.text).toContain(en);
      expect(arabic.text).not.toContain('لا يمكنني الاستماع إلى الرسائل الصوتية حاليًا');
    }
  });
  it('asks for a shorter note when a transcript is longer than a message the assistant can answer',async()=>{
    const result=await strategy().strategy.reply({...base,type:'audio',text:'كلام '.repeat(500),mediaId:'123'});
    expect(result.text).toContain('أقصر');
  });
});
