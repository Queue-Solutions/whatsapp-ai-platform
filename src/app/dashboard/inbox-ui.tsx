'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import {GapFaqEditor} from './gap-faq-editor';
import type {SupabaseClient} from '@supabase/supabase-js';
import {KnowledgeEditor,type Membership} from '@/modules/admin/knowledge-editor';
import {InboxRepository,attentionReason,conversationAssistantEnabled,conversationHasActiveIssue,conversationFlagged,conversationStateLabel,waitingLabel,egyptMobileDigits,recipientName,prepareReplyImage,type AssistantAvailability,type AssistantScope,type AttentionAction,type MessageSender,type Conversation,type InboxCounts,type InboxFilter,type InboxMessage,type InboxEvent,type MediaResult,type Survey} from '@/modules/admin/inbox';

const filters: {id:InboxFilter;label:string;empty:string}[] = [
  {id:'all',label:'All',empty:'No conversations yet. New WhatsApp messages will appear here.'},
  {id:'attention',label:'Needs attention',empty:'You’re all caught up. Conversations that need you will appear here.'},
  {id:'complaints',label:'Complaints',empty:'No complaints flagged. You can also mark a conversation manually.'},
  {id:'resolved',label:'Resolved',empty:'Conversations you resolve will appear here. Their messages stay available.'},
];


export function Inbox({db}:{db:SupabaseClient}){
  const params=useSearchParams();
  const repository=useMemo(()=>new InboxRepository(db),[db]);
  const knowledgeEditor=useMemo(()=>new KnowledgeEditor(db),[db]);
  const [memberships,setMemberships]=useState<Membership[]>([]);const [tenant,setTenant]=useState('');
  const [filter,setFilter]=useState<InboxFilter>(params.get('filter')==='attention'?'attention':'all');
  const [limit,setLimit]=useState(50);
  const [counts,setCounts]=useState<InboxCounts>({all:0,attention:0,complaints:0,resolved:0});
  const [conversations,setConversations]=useState<Conversation[]>([]);const [selected,setSelected]=useState('');
  const [assistantAvailability,setAssistantAvailability]=useState<AssistantAvailability|null>(null);
  const [draftDirty,setDraftDirty]=useState(false);const [working,setWorking]=useState(false);
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(draftDirty){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[draftDirty]);
  const discard=()=>!draftDirty||window.confirm('Discard unsaved changes in this conversation?');
  const [error,setError]=useState('');const [loading,setLoading]=useState(true);const [refresh,setRefresh]=useState(0);
  useEffect(()=>{let active=true;void new KnowledgeEditor(db).memberships().then(rows=>{if(active){setMemberships(rows);setTenant(rows[0]?.tenant_id??'');if(!rows.length)setLoading(false);}}).catch(()=>{if(active){setError('Could not load business access.');setLoading(false);}});return()=>{active=false;};},[db]);
  useEffect(()=>{
    if(!tenant||!assistantAvailability)return;let active=true;let running=false;
    const load=async()=>{
      if(running)return;running=true;
      try{
        const [rows,totals]=await Promise.all([repository.conversations(tenant,filter,limit,assistantAvailability.channelId),repository.counts(tenant,assistantAvailability.channelId)]);
        if(active){setConversations(rows);setCounts(totals);setSelected(id=>rows.some(c=>c.id===id)?id:rows[0]?.id??'');setError('');setNow(Date.now());}
      }catch{if(active)setError('Could not refresh conversations. Check your connection and try again.');}
      finally{running=false;if(active)setLoading(false);}
    };
    void load();const timer=setInterval(()=>void load(),10000);return()=>{active=false;clearInterval(timer);};
  },[repository,tenant,filter,limit,refresh,assistantAvailability]);
  const current=conversations.find(c=>c.id===selected);
  const canEdit=['owner','admin','agent'].includes(memberships.find(m=>m.tenant_id===tenant)?.role??'');
  const canEditFaq=['owner','admin'].includes(memberships.find(m=>m.tenant_id===tenant)?.role??'');
  function changeFilter(next:InboxFilter){
    if(filter===next||!discard())return;
    setDraftDirty(false);setSelected('');setConversations([]);setFilter(next);setLimit(50);setLoading(true);
  }
  return <main className="content inbox-content">
    <div className="page-title"><div><div className="eyebrow">YOUR CUSTOMER CONVERSATIONS</div><h1>Inbox</h1><p className="intro">See who needs you, reply personally, and keep every issue in view.</p></div><button className="text-button" disabled={working} onClick={()=>{if(discard())void db.auth.signOut({scope:'local'});}}>Sign out</button></div>
    <div className="toolbar"><label>Business<select value={tenant} disabled={loading||working} onChange={e=>{if(!discard())return;setDraftDirty(false);setTenant(e.target.value);setConversations([]);setSelected('');setAssistantAvailability(null);setCounts({all:0,attention:0,complaints:0,resolved:0});setLimit(50);setLoading(true);}}>{memberships.map(m=><option key={m.tenant_id} value={m.tenant_id}>{m.name}</option>)}</select></label><span className="draft-count">Updates every 10 seconds</span><button className="secondary" disabled={working} onClick={()=>setRefresh(n=>n+1)}>Refresh</button></div>
    {tenant&&
      <AssistantAvailabilityControl key={tenant} repository={repository} tenant={tenant} canApprove={canEditFaq} disabled={working} onWorking={setWorking} onAvailability={setAssistantAvailability}/>}
    <div className="inbox-filters" role="group" aria-label="Filter conversations">{filters.map(f=><button key={f.id} aria-pressed={filter===f.id} disabled={working} onClick={()=>changeFilter(f.id)}>{f.label}<span>{counts[f.id]}</span></button>)}</div>
    {error&&<p className="error" role="alert">{error}</p>}
    {loading?<p role="status">Loading conversations…</p>:!memberships.length?<p className="notice">Your account needs business access.</p>:<div className="inbox-grid">
      <nav className="conversation-list" aria-label="Conversations"><div className="list-heading">{filters.find(f=>f.id===filter)!.label}<span>{counts[filter]}</span></div>
        {!conversations.length&&<p className="empty-inbox">{filters.find(f=>f.id===filter)!.empty}</p>}
        {conversations.map(c=><button key={c.id} aria-current={c.id===selected?'true':undefined} disabled={working} onClick={()=>{if(c.id===selected)return;if(discard()){setDraftDirty(false);setSelected(c.id);}}}>
          <strong>{c.name}</strong><span className="customer-number" dir="ltr">{c.phone?`+${c.phone}`:c.username?`@${c.username} · Phone number not shared`:'Phone number not shared'}</span><span className={`mode-label ${conversationAssistantEnabled(c,assistantAvailability)?'':'human'}`}>{conversationStateLabel(c,assistantAvailability)}</span>
          {c.is_complaint&&<span className="complaint-chip">Complaint</span>}
          {conversationFlagged(c)&&c.attention_reason!=='complaint'&&<span className="attention-reason">{attentionReason(c.attention_reason,c.attention_summary)}</span>}
          {conversationHasActiveIssue(c)&&c.attention_summary&&<span className="conversation-summary">{c.attention_summary}</span>}
          {filter==='resolved'&&c.attention_state==='resolved'&&c.resolved_at&&<span className="attention-reason">Ticket resolved {formatTime(c.resolved_at)}</span>}
          {c.attention_state==='waiting'?<span className="waiting-time">{waitingLabel(c.attention_since,now)}</span>:<time>{formatTime(c.last_inbound_at)}</time>}
        </button>)}
        {conversations.length<counts[filter]&&<button className="load-conversations" disabled={working} onClick={()=>setLimit(n=>n+50)}>Load more conversations</button>}
      </nav>
      {current?<ConversationPanel key={`${tenant}:${current.id}`} repository={repository} knowledgeEditor={knowledgeEditor} tenant={tenant} conversation={current} assistantAvailability={assistantAvailability} canEdit={canEdit} canEditFaq={canEditFaq} onDraft={setDraftDirty} onWorking={setWorking} onRefresh={()=>setRefresh(n=>n+1)}/>:<div className="empty-conversation"><span aria-hidden="true">✓</span><h2>{filter==='attention'?'Nothing needs your attention':'Your conversations, in one place'}</h2><p>{filters.find(f=>f.id===filter)!.empty}</p></div>}
    </div>}
  </main>;
}

function AssistantAvailabilityControl({repository,tenant,canApprove,disabled,onWorking,onAvailability}:{repository:InboxRepository;tenant:string;canApprove:boolean;disabled:boolean;onWorking:(working:boolean)=>void;onAvailability:(availability:AssistantAvailability)=>void}){
  const [saved,setSaved]=useState<AssistantAvailability|null>(null);const [scope,setScope]=useState<AssistantScope>('all');
  const [selected,setSelected]=useState<string[]>([]);const [candidates,setCandidates]=useState<Conversation[]>([]);const [search,setSearch]=useState('');
  const [loading,setLoading]=useState(true);const [saving,setSaving]=useState(false);const [error,setError]=useState('');const [notice,setNotice]=useState('');
  const [phone,setPhone]=useState('');const [name,setName]=useState('');const [recipientBusy,setRecipientBusy]=useState('');
  useEffect(()=>{let active=true;
    void repository.assistantAvailability(tenant).then(async availability=>({availability,rows:await repository.conversations(tenant,'all',500,availability.channelId)})).then(({availability,rows})=>{
      if(!active)return;setSaved(availability);setScope(availability.scope);setSelected(availability.selectedConversationIds);setCandidates(rows);onAvailability(availability);
    }).catch(()=>{if(active)setError('Could not load assistant availability. Refresh and try again.');}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[repository,tenant,onAvailability]);
  const normalized=[...selected].sort();const savedSelected=[...(saved?.selectedConversationIds??[])].sort();
  const dirty=!!saved&&(scope!==saved.scope||normalized.join(',')!==savedSelected.join(','));
  const visible=candidates.filter(c=>`${c.name} ${c.phone??''} ${c.username??''}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  function toggle(id:string){setSelected(ids=>ids.includes(id)?ids.filter(value=>value!==id):[...ids,id]);setNotice('');}
  async function save(){if(!saved||saving||!dirty)return;if(scope==='selected'&&!selected.length&&!saved.approvedRecipients.length){setError('Approve at least one phone number before enabling selected chats.');return;}
    setSaving(true);onWorking(true);setError('');setNotice('');
    try{await repository.setAssistantAvailability(saved.channelId,scope,selected);const next={...saved,scope,selectedConversationIds:[...selected]};setSaved(next);onAvailability(next);setNotice('Assistant availability updated. The new setting applies to future messages.');}
    catch(e){setError((e as Error).message);}finally{setSaving(false);onWorking(false);}
  }
  async function refreshAvailability(){if(!saved)return;const next=await repository.assistantAvailability(tenant);setSaved(next);setScope(next.scope);setSelected(next.selectedConversationIds);onAvailability(next);}
  async function approve(){if(!saved||recipientBusy)return;setRecipientBusy('add');onWorking(true);setError('');setNotice('');
    try{const canonical=await repository.approveRecipient(saved.channelId,phone,name);await refreshAvailability();setPhone('');setName('');setNotice(existingRecipient?`Saved the name for +${canonical}.`:`+${canonical} is approved. Their very first message will be answered automatically.`);}
    catch(e){setError((e as Error).message);}finally{setRecipientBusy('');onWorking(false);}}
  async function remove(phoneToRemove:string){if(!saved||recipientBusy||!window.confirm(`Remove +${phoneToRemove} from approved AI replies? Future messages will stay in the inbox without an automatic reply.`))return;
    setRecipientBusy(phoneToRemove);onWorking(true);setError('');setNotice('');try{await repository.removeRecipient(saved.channelId,phoneToRemove);await refreshAvailability();setNotice(`+${phoneToRemove} was removed from approved AI replies.`);}
    catch(e){setError((e as Error).message);}finally{setRecipientBusy('');onWorking(false);}}
  const existingRecipient=!!saved?.approvedRecipients.some(r=>r.recipient===egyptMobileDigits(phone));
  const labels:Record<AssistantScope,{title:string;description:string}>={
    all:{title:'Assistant on',description:'Reply automatically in every eligible chat. Individually paused chats stay paused.'},
    off:{title:'Assistant off',description:'Keep receiving messages in the inbox without automatic replies.'},
    selected:{title:'Selected chats only',description:'Reply only in the chats you choose below.'},
  };
  return <section className="assistant-availability" aria-labelledby="assistant-availability-title">
    <div className="assistant-availability-heading"><div><span className={`availability-status ${scope}`}>{labels[scope].title}</span><h2 id="assistant-availability-title">Assistant availability</h2><p>Choose where the AI is allowed to answer. This does not change Meta recipient verification.</p></div>{dirty&&<span className="unsaved-indicator">Unsaved changes</span>}</div>
    {!canApprove&&<p className="availability-locked-note">Only admins can change where the assistant replies.</p>}
    {loading?<p role="status">Loading assistant settings…</p>:<fieldset disabled={disabled||saving||!canApprove}>
      <legend className="sr-only">Assistant availability mode</legend>
      <div className="availability-options">{(['all','off','selected'] as AssistantScope[]).map(value=>{const locked=value==='all'&&!!saved?.selectedOnly&&!saved.allChatsUnlocked&&saved.scope!=='all';
        return <label className={`${scope===value?'selected':''}${locked?' locked':''}`} key={value} title={locked?'Locked for the IRAM pilot':undefined}><input type="radio" name={`assistant-scope-${tenant}`} value={value} checked={scope===value} disabled={locked} onChange={()=>{setScope(value);setNotice('');}}/><span><strong>{labels[value].title}{locked&&<em className="lock-badge">Locked</em>}</strong><small>{locked?'Replies to every customer. Locked for this pilot until IRAM approves going live.':labels[value].description}</small></span></label>;})}</div>
      {scope==='selected'&&saved?.selectedOnly&&<div className="chat-selector approved-recipients"><div className="chat-selector-heading"><div><strong>Approved phone numbers</strong><small>Only these people can receive AI replies. They do not need to message first.</small></div><span>{saved.approvedRecipients.length} approved</span></div>
        {canApprove&&<div className="recipient-form"><label>Name (optional)<input value={name} maxLength={120} onChange={e=>setName(e.target.value)} placeholder="Employee name"/></label><label>Egyptian mobile number<input dir="ltr" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="01012345678 or +201012345678"/></label><button className="secondary" type="button" disabled={!phone.trim()||!!recipientBusy} onClick={()=>void approve()}>{recipientBusy==='add'?'Saving…':existingRecipient?'Save name':'Approve number'}</button></div>}
        <div className="approved-recipient-list">{saved.approvedRecipients.length?saved.approvedRecipients.map(recipient=><div key={recipient.recipient}><span><strong>{recipientName(recipient,candidates)}</strong><small dir="ltr">+{recipient.recipient}</small><em>{recipient.conversationId?'Chat connected':'Ready: no messages yet'}</em></span>{canApprove&&<span className="recipient-actions"><button className="text-button" type="button" disabled={!!recipientBusy} onClick={()=>{setPhone(`+${recipient.recipient}`);setName(recipient.displayName??'');setNotice('');}}>Edit name</button><button className="text-button" type="button" disabled={!!recipientBusy} onClick={()=>void remove(recipient.recipient)}>{recipientBusy===recipient.recipient?'Removing…':'Remove'}</button></span>}</div>):<p>No phone numbers approved yet.</p>}</div>
      </div>}
      {scope==='selected'&&!saved?.selectedOnly&&<div className="chat-selector"><div className="chat-selector-heading"><label>Choose chats<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search by name or number"/></label><span>{selected.length} selected</span></div><div className="chat-options" role="group" aria-label="Chats allowed to use the assistant">{visible.length?visible.map(c=><label key={c.id}><input type="checkbox" checked={selected.includes(c.id)} onChange={()=>toggle(c.id)}/><span><strong>{c.name}</strong><small dir="ltr">{c.phone?`+${c.phone}`:c.username?`@${c.username}`:'Phone number not shared'}</small></span></label>):<p>No matching chats.</p>}</div></div>}
      <div className="availability-actions"><button className="primary" type="button" disabled={!dirty||saving} onClick={()=>void save()}>{saving?'Saving…':'Save availability'}</button><span>A reply already being sent may still arrive.</span></div>
    </fieldset>}
    {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success" role="status">{notice}</p>}
  </section>;
}
function ConversationPanel({repository,knowledgeEditor,tenant,conversation:c,assistantAvailability,canEdit,canEditFaq,onRefresh,onDraft,onWorking}:{repository:InboxRepository;knowledgeEditor:KnowledgeEditor;tenant:string;conversation:Conversation;assistantAvailability:AssistantAvailability|null;canEdit:boolean;canEditFaq:boolean;onRefresh:()=>void;onDraft:(dirty:boolean)=>void;onWorking:(busy:boolean)=>void}){
  const messageList=useRef<HTMLDivElement>(null);const firstMessages=useRef(true);
  const [now,setNow]=useState(()=>Date.now());
  const [messages,setMessages]=useState<InboxMessage[]>([]);const [events,setEvents]=useState<InboxEvent[]>([]);const [limit,setLimit]=useState(100);
  const [error,setError]=useState('');const [notice,setNotice]=useState('');const [busy,setBusy]=useState(false);const [reload,setReload]=useState(0);
  const [loadedGapMessage,setGapMessage]=useState<InboxMessage|null>(null);
  const [faqTarget,setFaqTarget]=useState<{id:string;question:string}|null>(null);const [faqDirty,setFaqDirty]=useState(false);
  const [text,setText]=useState('');const [attempt,setAttempt]=useState<{id:string;text:string;blocked:boolean}|null>(null);
  const [photo,setPhoto]=useState<{blob:Blob;url:string}|null>(null);const photoInput=useRef<HTMLInputElement>(null);
  const [survey,setSurvey]=useState<Survey|null>(null);const surveyAttempt=useRef<string|null>(null);
  useEffect(()=>()=>{if(photo)URL.revokeObjectURL(photo.url);},[photo]);
  useEffect(()=>{onDraft(!!text||!!photo||faqDirty);},[text,photo,faqDirty,onDraft]);
  async function choosePhoto(file:File|undefined){if(!file)return;setError('');
    try{const blob=await prepareReplyImage(file);setPhoto({blob,url:URL.createObjectURL(blob)});setAttempt(null);if(text.length>1024)setNotice('Captions can be up to 1,024 characters. Shorten the text before sending.');}
    catch(e){setError((e as Error).message);}finally{if(photoInput.current)photoInput.current.value='';}}
  useEffect(()=>{let active=true;if(c.attention_message_id)void repository.attentionMessage(tenant,c.id,c.attention_message_id).then(value=>{if(active)setGapMessage(value);}).catch(e=>{if(active)setError((e as Error).message);});return()=>{active=false;};},[repository,tenant,c.id,c.attention_message_id,reload]);
  useEffect(()=>{let active=true;let running=false;const load=async()=>{if(running)return;running=true;try{const [m,e,v]=await Promise.all([repository.messages(tenant,c.id,limit),repository.events(tenant,c.id),repository.latestSurvey(tenant,c.id)]);if(active){setMessages(m);setEvents(e);setSurvey(v);setNow(Date.now());}}catch{if(active)setError('Could not refresh messages. Use Refresh to try again.');}finally{running=false;}};void load();const timer=setInterval(()=>void load(),10000);return()=>{active=false;clearInterval(timer);};},[repository,tenant,c.id,limit,reload]);
  useEffect(()=>{const el=messageList.current;if(!el||!messages.length)return;if(firstMessages.current||el.scrollHeight-el.scrollTop-el.clientHeight<100)el.scrollTop=el.scrollHeight;firstMessages.current=false;},[messages]);
  const gapMessage=loadedGapMessage?.id===c.attention_message_id?loadedGapMessage:null;
  const canSend=!c.blocked&&canEdit&&c.automation_mode==='human'&&c.attention_state==='in_progress'&&c.status==='open'&&Date.parse(c.last_inbound_at)>now-(23*60+55)*60000;
  async function action(value:AttentionAction){
    const clearsDraft=['resolve','resume'].includes(value);
    if(clearsDraft&&(text||photo||faqDirty)&&!window.confirm('Discard unsaved changes and continue?'))return false;
    setBusy(true);onWorking(true);setError('');setNotice('');
    try{
      await repository.attention(c,value);
      if(clearsDraft){setText('');setPhoto(null);setAttempt(null);setFaqTarget(null);setFaqDirty(false);}
      setNotice(({reply:'You’re replying personally. The assistant stays paused. A reply already being sent may still arrive.',pause:'Assistant paused for this chat. No issue was created.',resolve:'Assistant resumed for this chat. The ticket is closed and you can still find it under Resolved.',resume:'Assistant resumed for new messages. Earlier messages will not be replayed.',flag:'Flagged. This chat is now in Needs attention and the assistant is paused.',unflag:'Flag removed. The assistant was not switched on or off.',complaint:'Marked as a complaint. The assistant is paused.',remove_complaint:'Complaint label removed. The assistant mode has not changed.'})[value]);
      onRefresh();setReload(n=>n+1);return true;
    }catch(e){setError((e as Error).message);onRefresh();return false;}finally{setBusy(false);onWorking(false);}
  }
  async function send(event:React.FormEvent){event.preventDefault();if(!canSend||busy||(!text.trim()&&!photo)||attempt?.blocked||(photo&&text.trim().length>1024))return;
    const pending=attempt??{id:crypto.randomUUID(),text:text.trim(),blocked:false};setAttempt(pending);setBusy(true);onWorking(true);setError('');setNotice('');
    try{const state=photo?await repository.sendImage(c.id,pending.id,photo.blob,pending.text):await repository.send(c.id,pending.id,pending.text);
      if(state==='sent'){setText('');setPhoto(null);setAttempt(null);setNotice(photo?'Photo sent. Delivery status appears below it.':'Reply sent. Delivery status appears below the message.');}
      else{setAttempt({...pending,blocked:true});setNotice(state==='failed'?'Sending failed. Check the message status and resolve the connection before composing another reply.':'This reply may have been sent. Check WhatsApp before composing another reply; it will not be retried automatically.');}
    }catch(e){setAttempt({...pending,blocked:true});setError(`${(e as Error).message} Check the message list before composing another reply.`);}
    finally{setBusy(false);onWorking(false);setReload(n=>n+1);onRefresh();}
  }
  // A survey sent in the last 24 hours (answered or not) blocks another one; the database enforces the same rule.
  const windowOpen=Date.parse(c.last_inbound_at)>now-(23*60+55)*60000;
  const recentSurvey=!!survey&&Date.parse(survey.created_at)>now-24*3600000;
  async function sendSurvey(){
    if(busy||!window.confirm('Send a 1–5 satisfaction survey to this customer on WhatsApp?'))return;
    // Reuse the request id after an error so a retry can never send twice.
    const id=surveyAttempt.current??crypto.randomUUID();surveyAttempt.current=id;
    setBusy(true);onWorking(true);setError('');setNotice('');
    try{
      const state=await repository.sendSurvey(c.id,id);surveyAttempt.current=null;
      setNotice(state==='sent'?'Survey sent. The rating appears here when the customer answers.':state==='failed'?'The survey could not be sent. Check the message status below.':'The survey may have been sent. Check WhatsApp; it will not be sent again automatically.');
    }catch(e){setError((e as Error).message);if(/already sent|24 hours|blacklisted/.test((e as Error).message))surveyAttempt.current=null;}
    finally{setBusy(false);onWorking(false);setReload(n=>n+1);onRefresh();}
  }
  async function resetContext(){
    const draftWarning=text||photo||faqDirty?' Your unsaved reply or FAQ changes will also be discarded.':'';
    if(!window.confirm(`Reset the agent context? Previous messages will remain visible, but the AI will no longer use them. Any survey rating is deleted, and you can send a new survey right away.${draftWarning}`))return;
    setBusy(true);onWorking(true);setError('');setNotice('');
    try{
      await repository.resetContext(c);setText('');setPhoto(null);setAttempt(null);setFaqTarget(null);setFaqDirty(false);
      setSurvey(null);setNotice('Agent context reset. The existing transcript is preserved, the survey rating is cleared, and the next customer message will be treated as a new conversation.');
      onRefresh();setReload(n=>n+1);
    }catch(e){setError((e as Error).message);onRefresh();}finally{setBusy(false);onWorking(false);}
  }
  const disabled=!!c.blocked||!canEdit||busy||c.status!=='open';
  async function prepareFaqReply(answer:string){
    if(text&&!window.confirm('Replace your unsent reply with the saved FAQ answer?'))return;
    if(await action('reply')){setText(answer.slice(0,4096));setAttempt(null);setFaqTarget(null);setFaqDirty(false);setNotice(answer.length>4096?'FAQ saved. The answer was shortened to fit a WhatsApp reply; review it before sending.':'FAQ saved. Review your personal reply below and choose Send reply when ready.');}
  }
  function closeFaq(){if(!faqDirty||window.confirm('Discard the unsaved FAQ changes?')){setFaqTarget(null);setFaqDirty(false);}}
  const hasActiveIssue=conversationHasActiveIssue(c);const flagged=conversationFlagged(c);

  return <section className="conversation-panel" aria-label={`Conversation with ${c.name}`}>
    <div className="conversation-header"><div><h2>{c.name}</h2><span className="customer-number" dir="ltr">{c.phone?<a href={`tel:+${c.phone}`}>+{c.phone}</a>:c.username?`@${c.username} · Phone number not shared`:'Phone number not shared'}</span><span className={`mode-label ${conversationAssistantEnabled(c,assistantAvailability)?'':'human'}`}>{conversationStateLabel(c,assistantAvailability)}</span>{c.is_complaint&&<span className="complaint-chip">Complaint</span>}{survey&&<span className={`survey-chip${survey.score!=null&&survey.score<=2?' low':''}`} title={survey.responded_at?`Rated ${formatTime(survey.responded_at)}`:`Survey sent ${formatTime(survey.created_at)}`}>{survey.score!=null?`Rated ${survey.score}/5 ${'★'.repeat(survey.score)}`:'Survey sent · No rating yet'}</span>}</div>
      <div className="conversation-controls">
        <button className="primary" disabled={disabled||c.attention_state==='in_progress'} onClick={()=>void action('reply')}>Reply personally</button>
        <button className="secondary" title="Keep the transcript but make the agent forget earlier messages" disabled={disabled} onClick={()=>void resetContext()}>Reset</button>
        <button className="secondary" title={recentSurvey?'A survey was already sent in the last 24 hours':!windowOpen?'WhatsApp allows a survey only within 24 hours of the customer’s last message':'Send a 1–5 satisfaction survey to this customer'} disabled={disabled||recentSurvey||!windowOpen} onClick={()=>void sendSurvey()}>Survey</button>
        {flagged?<button className="secondary flagged" title="Remove the flag and complaint label. The assistant is not switched on or off." disabled={disabled} onClick={()=>void action('unflag')}>Remove flag</button>
          :<button className="secondary" title="Move this chat to Needs attention and pause the assistant" disabled={disabled} onClick={()=>void action('flag')}>Flag</button>}
        {/* An open ticket is closed into Resolved when the assistant takes over again, so its history is kept. */}
        {hasActiveIssue?<button className="secondary" title="Hand the chat back to the assistant and move this ticket to Resolved" disabled={disabled} onClick={()=>void action('resolve')}>Resume assistant</button>
          :c.automation_mode==='human'?<button className="secondary" disabled={disabled} onClick={()=>void action('resume')}>Resume assistant</button>
          :<button className="secondary" disabled={disabled} onClick={()=>void action('pause')}>Pause assistant</button>}
      </div>
    </div>
    {c.blocked&&<p className="notice">This customer is blacklisted. <a href="/dashboard/blacklist">Review the block</a> before replying or resuming the assistant.</p>}
    {hasActiveIssue&&<div className="attention-detail">
      <div><strong>{c.attention_reason?attentionReason(c.attention_reason,c.attention_summary):'Replying personally'}</strong><p dir="auto">{c.attention_summary||'You’re handling this conversation personally.'}</p>{c.attention_reason==='knowledge_gap'&&<div className="knowledge-gap-details">{gapMessage?.body&&<><span className="gap-detail-label">Latest unanswered question</span><blockquote dir="auto">{gapMessage.body}</blockquote></>}<p><b>Suggested next step:</b> Check the saved information, confirm the answer, then reply or add it to FAQs.</p><p>{c.automation_mode==='auto'?c.attention_state==='resolved'?'This review is resolved. The assistant can answer new questions.':'The assistant can still answer other questions. This flag stays until you resolve it.':'The assistant is paused while you handle this conversation.'}</p>{canEditFaq&&gapMessage?.body&&<button className="secondary" disabled={disabled||!!faqTarget} onClick={()=>setFaqTarget({id:gapMessage.id,question:gapMessage.body!})}>Add to FAQs</button>}</div>}<span>{c.attention_state==='waiting'?waitingLabel(c.attention_since,now):'In progress · You’re replying personally'}</span></div>
    </div>}
    {c.followup_state!=='none'&&conversationHasActiveIssue(c)&&<section className="followup-card" aria-label="Personal follow-up">
      <strong>{c.followup_purpose==='career'?'Job application':'Personal follow-up'}</strong>
      <p>{c.attention_state==='resolved'?'This follow-up is marked resolved.':c.followup_state==='ready'?(c.followup_purpose==='career'?'Application details are ready. Contact this applicant only if the desired role is needed.':'Ready for personal contact. Please contact this customer shortly.'):c.followup_state==='declined'?'The customer chose not to share contact details. You can reply in this conversation.':c.automation_mode==='human'?'Contact details are incomplete. The assistant is paused, so you can collect them personally.':c.followup_purpose==='career'&&!c.followup_role?'Waiting for the applicant’s desired job role.':'Waiting for the customer’s name and contact number. The assistant is collecting these details.'}</p>
      <dl>{c.followup_purpose==='career'&&<div><dt>Desired role</dt><dd dir="auto">{c.followup_role||'Not provided yet'}</dd></div>}<div><dt>Name</dt><dd dir="auto">{c.followup_name||'Not provided yet'}</dd></div><div><dt>Phone</dt><dd dir="ltr">{c.followup_phone?<a href={`tel:+${c.followup_phone}`}>+{c.followup_phone}</a>:'Not provided yet'}</dd></div></dl>
      {c.followup_purpose!=='career'&&c.followup_state==='ready'&&c.attention_state!=='resolved'&&<p>Contact the customer personally, then mark the conversation resolved.</p>}
    </section>}
    {faqTarget&&<GapFaqEditor key={faqTarget.id} editor={knowledgeEditor} tenant={tenant} messageId={faqTarget.id} question={faqTarget.question} onClose={closeFaq} onPrepare={prepareFaqReply} onDirty={setFaqDirty} onWorking={value=>{setBusy(value);onWorking(value);}}/>}
    <div ref={messageList} className="message-list" aria-label="Messages">{messages.length>=limit&&limit<500&&<button className="text-button" onClick={()=>setLimit(n=>n+100)}>Load older messages</button>}{!messages.length&&<p className="empty-inbox">No messages to show.</p>}{messages.map(m=><article key={m.id} className={`message-bubble ${m.direction}${m.sender&&m.sender!=='assistant'?' from-person':''}`}>{m.message_type==='image'?<><MessageImage repository={repository} message={m}/>{m.body&&<p dir="auto">{m.body}</p>}</>:m.message_type==='audio'?<><MessageAudio repository={repository} message={m}/>{m.body&&<p dir="auto" className="voice-transcript"><span title="Written automatically from the voice note; it may contain mistakes.">Transcript</span>{m.body}</p>}</>:<p dir="auto">{m.body||`[${m.message_type} message]`}</p>}<div className="message-meta">{m.sender&&<SenderTag sender={m.sender} author={m.author}/>}<time>{formatTime(m.occurred_at)}</time>{m.direction==='outbound'&&<span>{deliveryLabel(m.delivery_status)}</span>}</div></article>)}</div>
    <div className="reply-area">{!canEdit?<p className="notice">This account has read-only access.</p>:<form onSubmit={send}>{photo&&<div className="photo-draft">
        {/* eslint-disable-next-line @next/next/no-img-element -- private blob URL */}
        <img src={photo.url} alt="Photo to send"/>
        <button type="button" className="text-button" disabled={busy||!!attempt?.blocked} onClick={()=>{setPhoto(null);setAttempt(null);}}>Remove photo</button></div>}<label>{photo?'Caption (optional)':'Your reply'}<textarea dir="auto" rows={3} maxLength={photo?1024:4096} value={text} onChange={e=>{setText(e.target.value);setAttempt(null);}} disabled={!canSend||busy||!!attempt?.blocked} placeholder={c.attention_state!=='in_progress'?'Choose “Reply personally” to write a reply.':photo?'Add a caption…':'Write your reply…'}/></label>
      <input ref={photoInput} type="file" accept="image/jpeg,image/png,image/heic,image/heif,image/webp" hidden onChange={e=>void choosePhoto(e.target.files?.[0])}/><div className="composer-actions"><span>{c.attention_state!=='in_progress'?'Reply personally pauses the assistant for this conversation.':!canSend?'Wait for a new customer message to reopen the reply window.':'Your reply goes directly to this WhatsApp conversation.'}</span>{attempt?.blocked?<button type="button" className="secondary" onClick={()=>{setAttempt(null);setText('');setPhoto(null);setNotice('');setError('');}}>Compose another reply</button>:<span className="composer-buttons"><button type="button" className="secondary" disabled={!canSend||busy} onClick={()=>photoInput.current?.click()}>{photo?'Change photo':'Add photo'}</button><button className="primary" disabled={!canSend||busy||(!text.trim()&&!photo)}>{busy?'Working…':photo?'Send photo':'Send reply'}</button></span>}</div></form>}
      {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success" role="status">{notice}</p>}
      {!!events.length&&<details className="conversation-activity"><summary>Conversation activity</summary><ul>{events.map(e=><li key={e.id}>{eventLabel(e.event_type)} · {formatTime(e.created_at)}</li>)}</ul></details>}
    </div>
  </section>;
}
const imageCache=new Map<string,string|null>();
/** Loads a WhatsApp photo through the authenticated image route, once per message. */
function MessageImage({repository,message}:{repository:InboxRepository;message:InboxMessage}){
  const known=imageCache.get(message.id);
  const [url,setUrl]=useState<string|null|undefined>(message.media_id?known:null);
  useEffect(()=>{if(!message.media_id||imageCache.has(message.id))return;let active=true;
    void repository.image(message.id).catch(()=>null).then(value=>{
      if(imageCache.size>=150){const [oldest,oldUrl]=imageCache.entries().next().value!;if(oldUrl)URL.revokeObjectURL(oldUrl);imageCache.delete(oldest);}
      imageCache.set(message.id,value);if(active)setUrl(value);});
    return()=>{active=false;};},[repository,message.id,message.media_id]);
  if(url===undefined)return <p className="photo-status">Loading photo…</p>;
  if(!url)return <p className="photo-status">{message.direction==='outbound'&&!message.media_id?'Photo':'Photo no longer available on WhatsApp'}</p>;
  return <a className="message-photo" href={url} target="_blank" rel="noopener noreferrer">
    {/* eslint-disable-next-line @next/next/no-img-element -- private blob URL */}
    <img src={url} alt={message.body?`Photo: ${message.body}`:'Photo'}/>
  </a>;
}
const audioCache=new Map<string,MediaResult>();
/** A voice note loads only when staff press Play, then stays cached for this session. */
function MessageAudio({repository,message}:{repository:InboxRepository;message:InboxMessage}){
  const [state,setState]=useState<MediaResult|'idle'|'loading'>(()=>audioCache.get(message.id)??'idle');
  // Play straight away only after a press, never when a cached note re-renders.
  const [pressed,setPressed]=useState(false);
  if(!message.media_id)return <p className="voice-status">Voice note · open WhatsApp to listen (received before dashboard playback was available)</p>;
  const load=()=>{setPressed(true);setState('loading');
    void repository.media(message.id).catch(():MediaResult=>({state:'unavailable'})).then(result=>{
      if(audioCache.size>=50){const [oldest,old]=audioCache.entries().next().value!;if(old.state==='ready')URL.revokeObjectURL(old.url);audioCache.delete(oldest);}
      if(result.state==='ready')audioCache.set(message.id,result);
      setState(result);});};
  if(state==='idle')return <button type="button" className="voice-play" onClick={load}>▶ Play voice note</button>;
  if(state==='loading')return <p className="voice-status">Loading voice note…</p>;
  if(state.state==='too_large')return <p className="voice-status">This voice note is too long to play here. Listen to it in WhatsApp.</p>;
  if(state.state!=='ready')return <p className="voice-status">Voice note no longer available on WhatsApp. <button type="button" className="text-button" onClick={load}>Try again</button></p>;
  return <div className="voice-note">
    <audio controls autoPlay={pressed} preload="auto" src={state.url} aria-label="Voice note"/>
    <a href={state.url} download="voice-note">Download</a>
  </div>;
}
function formatTime(value:string){return new Date(value).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});}
const senderTags:Record<MessageSender,{label:string;title:string}>={
  assistant:{label:'✦ AI',title:'Sent automatically by the AI agent'},
  you:{label:'You',title:'Sent by you from the dashboard'},
  team:{label:'Team member',title:'Sent by a team member from the dashboard'},
  business_app:{label:'WhatsApp app',title:'Sent by a person from the WhatsApp Business app'},
  survey:{label:'Survey',title:'Satisfaction survey sent from the dashboard'},
};
function SenderTag({sender,author}:{sender:MessageSender;author?:string}){
  const tag=senderTags[sender];
  const named=sender==='team'&&author;
  return <span className={`sender-tag ${sender==='assistant'?'ai':'person'}`} dir="auto" title={named?`Sent by ${author} from the dashboard`:tag.title}>{named?author:tag.label}</span>;
}
function deliveryLabel(status:string){return ({sending:'Sending',sent:'Sent',delivered:'Delivered',read:'Read',failed:'Failed',needs_review:'Delivery uncertain · check WhatsApp',queued:'Queued'} as Record<string,string>)[status]??status;}
function eventLabel(type:string){return ({knowledge_gap:'Missing business information flagged',paused:'Assistant paused',resumed:'Returned to assistant',agent_context_reset:'Agent context reset',manual_reply:'Personal reply prepared',human_requested:'Customer requested a person',complaint:'Flagged as a complaint',flagged:'Marked for your attention',reply_personally:'Replying personally',resolved:'Marked resolved',complaint_removed:'Complaint label removed',unflagged:'Flag removed',survey_sent:'Satisfaction survey sent',survey_answered:'Customer answered the survey',customer_follow_up:'Reopened after a customer message'} as Record<string,string>)[type]??'Conversation updated';}

