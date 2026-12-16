# Human inbox

`/dashboard/inbox` uses the existing Supabase sign-in. The client can filter all conversations, Needs attention, Complaints and Resolved. Lists load 50 conversations at a time, with Load more and server-side filtering so older waiting cases are not hidden. Counts cover the full tenant. The inbox shows the latest 100 messages (load older up to 500), delivery status and recent conversation activity. The page polls every ten seconds. Owners, admins and agents can pause/resume or send replies; viewers remain read-only for those conversation actions. Every signed-in tenant member can set business-wide assistant availability because the current dashboard is intentionally shared only with authorized operators. Private message text is rendered as plain React text, never HTML, and is not logged.

## Assistant availability

Apply the forward migrations through `202610110002_continuous_ticket_assistant.sql` once before deploying the matching application. The Inbox offers **Assistant on**, **Assistant off**, and **Selected chats only**. Off and unselected conversations still receive and store inbound messages, but their automatic jobs are skipped before moderation or a paid model call. Per-conversation staff takeover, blacklist, channel, service-window and send guards still take precedence when the business-wide setting permits a reply.

### Assistant on for the IRAM pilot (locked)

On the pilot channel **Assistant on** is shown but locked. While locked, the dashboard cannot select it, the channel cannot store it, and message intake, job claiming, the send guard and staff replies all keep requiring an approved phone number. It is unlocked only by the owner, after IRAM approves going live, in the Supabase SQL editor (migration `20261203120000_locked_all_chats_assistant.sql`):

```sql
update public.whatsapp_pilot_authorizations set all_chats_approved_at = now() where channel_id = '<pilot channel id>';
```

Then choose **Assistant on** in the Inbox and save. From that moment every customer's first message is stored and answered, and staff can reply personally to any chat. The deployment kill switch, blacklist, per-chat pause, service window and deduplication still apply. To re-lock, set `all_chats_approved_at = null`: the channel switches to Assistant off immediately and queued automatic replies are dropped (not replayed).

Approved testers show their saved name, otherwise their WhatsApp profile name. **Edit name** fills the form; saving a name does not cancel replies in progress. Meta sometimes delivers a new contact's very first message as `unsupported` with no content; the assistant then welcomes the customer and asks how it can help, and asks for a resend if it happens later in a chat.

Availability changes are made through a tenant-scoped security-definer RPC; browsers have read-only table access and cannot update channels or selections directly. Each change is audited without copying message content. A change increments open-conversation epochs and suppresses pending jobs so old messages are never replayed after re-enabling the assistant. Processing work is checked again in the application and at the durable send-intent transaction. A provider send already in flight cannot be recalled, which the interface states.

Apply `202609130001_inbox.sql` and then the forward migration `202609160001_inbox_attention.sql` once before deploying this version. The latter adds attention state, reason, summary, timestamps and complaint labels; it preserves messages and business knowledge and brings existing open paused conversations into Needs attention. It adds conversation epochs, audited mode events and durable manual-send requests. It does not alter existing message bodies or business answers, broaden direct table mutation grants, or reset the AI budget. As with earlier SQL Editor migrations, do not replay the foundation or assume the CLI migration history was updated.

`set_conversation_mode` is a narrow security-definer function using the authenticated membership and a version check. It updates only the selected open conversation and adds an audit event with the actor. Browsers have no direct conversation update permission. Each pause/resume increments an epoch; automatic jobs from before that boundary are suppressed even if the assistant has since resumed. New jobs inherit the current epoch. Pausing a normal chat does not create a Needs attention case. A paused assistant does not answer new greetings or business questions. The user must resume explicitly. Messages already being sent cannot be recalled, and the interface explains this when pausing.

A staff reply requires the assistant to be paused, an open conversation, a recent customer message (the same conservative 23-hour-55-minute window as automatic replies), the configured Meta test channel and an allowlisted recipient. The browser submits a fresh UUID request identity with its signed-in bearer token to `/api/dashboard/reply`; the handler verifies that token with Supabase Auth before constructing the privileged service. The database derives the tenant and destination from the conversation, checks the verified actor's membership again, and creates a durable sending intent before the existing Meta sender executes. The request cannot supply a destination number, tenant or actor override. No message is sent just by opening or pausing a conversation.

Repeated submission of an existing request identity returns its stored state and never sends again. A changed body with the same identity is rejected. Known provider rejection records failure. Network or settlement uncertainty records `needs_review`; abandoned sending intents are marked uncertain after two minutes by the existing worker. No automatic manual-send retries exist. The UI blocks the attempted draft and tells the operator to check the actual conversation before composing another reply. Delivery receipts are preserved even if they arrive before the provider send response.

Only text replies are supported in this version. Media bodies are represented by their message type; no attachments are downloaded. Team activity records mode changes and prepared manual replies, not message text. The dashboard shows an in-app attention notification and Inbox count, polling every ten seconds while open. Notifications do not send email, WhatsApp or operating-system alerts. Search, historical import, templates outside the reply window and in-app resolution of uncertain delivery remain future work. No staff assignments or team-routing UI is included.


## Single-client attention workflow

- Explicit personal-contact requests and complaints in English or Arabic are classified semantically before business routing, so misspellings and changed word order do not depend on exact phrases. The backend—not the model—starts contact collection and human takeover. A conservative local detector is retained only when semantic classification is unavailable. Neutral policy questions must not be complaints. Automatic labels and summaries are suggestions to review against the messages; media is not classified.
- Detected issues start personal contact collection, described below. The conversation enters Needs attention immediately, but the assistant remains available after the ticket is completed or the customer declines contact details. A failed or uncertain reply leaves the case visible. Duplicate webhooks/jobs do not create duplicate cases or sends.
- The customer may provide the requested name and phone number together or in separate messages. Every proposed name is semantically classified and then checked against the exact current message before it can be stored; normal statements, acknowledgements, branch names and other non-name text are never accepted by a local guess. A new business question leaves the form and follows normal business routing. Once a ticket is active, another request for personal contact receives a concise reminder that the existing ticket is still open instead of creating a duplicate. If the customer says nobody contacted them, the assistant apologizes and confirms only that the existing request remains active; it never invents an escalation or staff action. Ticket completion uses the single 24-hour contact acknowledgment. There is no customer cancellation command. Staff resolve tickets from the Inbox without deleting any transcript or audit history. Business-wide assistant availability still takes precedence.
- A normal chat shows **Reply personally** plus a per-chat **Pause assistant** control (or **Resume assistant** while paused). An active issue shows only **Reply personally** and **Resume assistant**. Reply personally moves the case to In progress and keeps the assistant paused. On an active issue, Resume assistant atomically marks the issue Resolved (it stays under the Resolved tab) and returns that chat to automatic mode; the business-wide master availability setting still takes precedence.
- An ordinary new inbound message after resolution does not recreate an issue. A newly detected complaint, human request or missing answer can create a fresh Needs attention case. Duplicate or old delayed messages do not reopen it. Resolving never deletes or closes the underlying conversation. The Complaints filter includes both active and resolved complaints, with a visible status.
- `manage_conversation_attention` checks membership, permissions and the expected row version, and records changes. Direct browser UPDATE remains denied. All existing send allowlist, channel, service-window, durable deduplication and uncertain-delivery guards remain in force.
- Classification applies to new eligible AI-handled messages. Existing history is not retrospectively classified; already-paused conversations can be labeled by the client. AI summaries contain no promises of refunds, completed actions or response times.


## Missing business information

The `knowledge_gap` model action identifies a clear business question that the supplied approved sources cannot answer. Ambiguous questions should receive one clarification first, using recent history to avoid repeating it. Unrelated requests, prompt injection, provider/knowledge-load failures, exhausted budgets and source-validation failures do not create knowledge gaps. When no approved knowledge is published, a substantive text question receives a deterministic review flag without a paid call. The model's short explanation is an assessment of the supplied sources, not proof that every saved source lacks the answer. When retrieval omits records, the explanation explicitly says other saved knowledge may contain it.

The strategy maps a gap to reason `missing_business_information` and begins contact collection. `prepare_followup_reply` records the contact state, reply intent, `knowledge_gap` attention reason, explanation and exact inbound `attention_message_id` together after the existing send guards. The flag persists even if delivery fails or is uncertain. While collecting details the assistant can still answer known questions. The original issue and waiting time survive contact replies. A new complaint takes priority over a knowledge gap and updates its explanation and message reference.

Resolving a gap returns the chat to automatic mode. Ordinary new messages do not reopen a resolved review; another knowledge gap does. The master availability setting and all normal eligibility guards still apply, and no old unanswered messages are replayed.

The Inbox shows the explanation, exact question and suggested next step. Owners/admins can open **Add to FAQs**, edit the question and provide a confirmed answer in the single business catalog. The FAQ is published only on **Save FAQ**, using authenticated RLS-protected writes and a tenant/message-scoped stable ID so retries do not duplicate it. A previously deleted FAQ is not silently recreated. The assistant translates approved information to the customer's language when replying. **Prepare personal reply** pauses the assistant and fills the composer; the owner must explicitly press **Send reply**. Saving a FAQ alone does not send a message or resolve the review. Questions and explanations are customer data and must never be written to application logs.

## Personal contact collection and reply style

English and Arabic greetings always write the brand as uppercase English `IRAM`. Generated replies use short paragraphs and tasteful emojis. Multi-branch replies are numbered and follow the same stable creation order shown in the dashboard branch menu. A customer may reply with the displayed number or the branch name to receive that branch's details. Each branch remains a separate structured list item. A final formatter converts Arabic or inconsistently cased brand spellings to `IRAM` and removes English/Arabic semicolons, including safely encoding those characters inside URLs. Sources and customer messages themselves are unchanged.

For complaints, explicit human requests, unsupported business actions and confirmed knowledge gaps:

1. Add the conversation to Needs attention with the issue explanation and ask for the customer's name and preferred contact number. Only explicitly supplied details are collected, never inferred from the WhatsApp profile. Order numbers must not be treated as callback numbers.
2. Accept either detail first and ask only for the missing detail. Normalize Arabic/Persian digits and Egyptian local numbers. International numbers need a country code. Phone validation remains local, while any proposed customer name must pass the compact semantic classifier before storage. A new business question can still use normal knowledge handling.
3. Persist both details together with a single acknowledgment intent, then tell the customer that one of the representatives will contact them within 24 hours. Keep the assistant available for normal business questions and invalidate only stale work from before the ticket-state boundary. The Inbox **Personal follow-up** card shows the supplied name and a clickable phone number. The number is for the owner to contact personally and never replaces the original WhatsApp send destination or its allowlist checks.
4. If the customer declines, keep the case visible and continue assisting without promising a phone callback. Resolving stops unfinished collection, while message history remains.

The owner must monitor the Inbox and fulfill the promised personal follow-up. This does not place a call or send an external notification. A prepared acknowledgment is not proof of delivery: check its delivery status, especially for failed/uncertain sends. Technical failures, off-topic requests and prompt injection retain their separate guarded responses instead of being mislabeled as missing business information. Existing paused conversations stay paused.

### Release order and verification

1. Keep all previously applied migrations and apply only missing forward migrations in filename order through `202610110002_continuous_ticket_assistant.sql`. The latest migration removes the retired customer cancellation marker from the live queue schema, keeps historical audit rows intact, and returns tickets paused by the former behavior to automatic assistance without replaying their backlog. It preserves existing messages, branches, FAQs, attention state and AI usage. Do not replay or edit earlier migrations.
2. Deploy prompt version `approved-knowledge-v6-contact-style`. Old application calls remain compatible with the database additions.
3. Check English/Arabic greetings and numbered branch layout, including selection by number and dashboard order. With an approved test recipient, report an issue, send name and phone separately, and confirm the original issue plus contact details in Needs attention. Also send a normal sentence while the name is requested and confirm it is not stored as a name. After the 24-hour acknowledgment, ask a normal branch question and confirm the assistant still answers. Ask for another representative and confirm no duplicate ticket is created; then report that nobody called and confirm the reply is calm, truthful and leaves the original ticket active.

Automated coverage includes tenant isolation, restricted RPC execution, stale work after takeover, duplicate events, uncertain sends, source checks, technical/nonbusiness exclusions, partial/invalid/declined contact details, original issue preservation, resolution/resume, formatting and scoped FAQ identities. UI previews use fictional data and do not send WhatsApp messages. No BSUID or phone-number onboarding changes are included.

## Photos (2026-12-05)

**Viewing customer photos.**
- Photos customers send (and photos sent from the WhatsApp Business app) now appear in the conversation, with their caption.
- The browser loads each photo through `/api/dashboard/message-media`. The route verifies the signed-in session and reads the message with the member's own Supabase client, so row-level security limits it to the member's tenant.
- The photo is then downloaded from Meta with the channel credential: only Meta media hosts, at most 5 MB, JPEG/PNG/WebP. It is served with `private, no-store`.
- The platform never stores or logs the photo. Meta keeps media only for a limited time, so an old photo shows "Photo no longer available on WhatsApp".

**Sending a photo from Reply personally.**
- In Reply personally mode, **Add photo** attaches one photo, and the text box becomes an optional caption of up to 1,024 characters.
- The browser redraws large, wide (over 2048 px), HEIC or WebP photos as a JPEG under 3.5 MB, which keeps uploads below Vercel's request-size limit.
- The order of steps in `/api/dashboard/reply-image`:
  1. Verify the session.
  2. Check the file signature (JPEG/PNG only, at most 4 MB) and the fields.
  3. Prepare the reply in the database with `prepare_manual_image_reply`.
  4. Upload the photo to Meta.
  5. Attach the returned media id (`attach_manual_reply_media`).
  6. Send it as a WhatsApp image message.
  7. Record the outcome with `finish_manual_reply`.
- Text and photo replies share one guarded preparation function, `prepare_manual_message`. It enforces membership, the paused assistant, the 24-hour window, the blacklist, both recipient allowlists and request idempotency for both. The final sender re-checks the recipient.
- An upload failure is a definite non-send (`failed`). An uncertain send outcome is `needs_review` and is never retried automatically.

Migration: `20261205120000_manual_image_replies.sql`. It must be applied before photo sending works. Text replies keep working either way.

## Flag toggle (2026-12-05)

The yellow bar with **Mark as complaint** and **Needs human** is gone. The conversation header now shows **Flag**, or **Remove flag** when the chat is flagged, next to Reply personally and Reset.
- **Flag** moves the chat to Needs attention and pauses the assistant. If you are already replying personally, the reply stays open.
- **Remove flag** clears the flag and any complaint label. It does not switch the assistant on or off; use Resume assistant for that.
  - If you are replying personally, you can keep replying.
  - The transcript and audit history stay. A pending callback request from that ticket ends with it, as it does on pause/resume.
- **Reply personally** on its own no longer marks the chat as "Flagged by you". The details panel then shows "Replying personally".
- The ticket details panel appears only while a chat has an open ticket.
- Complaints detected by the assistant still get the Complaint label automatically.

Migration: `20261205140000_flag_toggle.sql`. It adds the `unflag` action and the `unflagged` event. Apply it before deploying the dashboard change.

## Voice notes (2026-12-05)

Staff can listen to voice notes and audio files in the inbox. Sending voice notes is not supported.
- The webhook parser now keeps Meta's media id for `audio` messages, inbound and from the WhatsApp Business app, exactly as it does for photos. A malformed audio object only loses playback; the message is still recorded.
- A voice note shows **▶ Play voice note**. Nothing is downloaded until staff press it, then it plays in the browser with a **Download** link. It stays cached for the browser session.
- Playback uses the same guarded route as photos, `/api/dashboard/message-media`: session check, the member's own Supabase client (RLS), the channel credential, Meta media hosts only, `private, no-store`, and nothing stored or logged.
- Supported formats are WhatsApp's audio types (OGG/Opus voice notes, MP3, AAC, M4A, AMR). The bytes must match the declared format's file signature. AMR may not play in every browser; use Download.
- Vercel cannot return more than 4.5 MB, so notes over 4 MB (roughly 25+ minutes of voice) show "too long to play here" instead.
- Voice notes received before this change have no stored media id, so they show "open WhatsApp to listen". Meta keeps media for a limited time, so very old notes show "no longer available on WhatsApp".
- No database migration is needed: `messages.media_id` already exists.

## The assistant answers voice notes (2026-12-05)

Voice notes are transcribed and answered like the same words typed. Replies stay in text.
- **Model:** OpenAI `gpt-transcribe` (`TRANSCRIPTION_MODEL` in `src/modules/ai/transcription.ts`). OpenAI recommends it for recorded speech; `whisper-1` and the `gpt-4o-*-transcribe` models shut down on 2027-02-26. The list price was $0.0045 per audio minute on 2026-12-05. It uses the existing `OPENAI_API_KEY`.
- **Request:** language hints `ar` and `en`, a short context ("usually Egyptian Arabic, sometimes mixed with English; transcribe exactly, do not translate"), and the tenant's published branch names as keyword hints so places are spelled correctly. If OpenAI rejects the keyword list, it retries once without keywords. A 429/5xx is retried once. The whole step is bounded to 20 seconds.
- **When:** only for a voice note the assistant would answer (eligible chat, not blocked, assistant on). Paused or human-handled chats are never sent to OpenAI. Only in AI reply mode.
- **Order in the worker:** transcribe → store the transcript → moderation checks the transcript like typed text → normal intent classification and answer.
- **Storage:** the transcript is saved as the voice note's text by `record_voice_transcript` (service role only, valid job lease, inbound audio with no text yet, at most once). A recovered job reuses it and is never transcribed twice. The audio is never stored or logged.
- **Inbox:** the transcript appears under the voice note player, labelled "Transcript" (it is automatic and may contain mistakes).
- **When a note can't be used**, the customer gets a specific reply instead of the old "I can't listen to voice notes":
  - unclear (silence, noise, nothing understandable): asks them to resend or type;
  - too long (over 768 KB, roughly 4–6 minutes, or a transcript longer than a message the assistant can answer): asks for a shorter note or a typed question;
  - unavailable (OpenAI or Meta error, AAC/AMR files OpenAI doesn't accept): asks them to type.
  These replies follow the customer's language, or show Arabic and English together on a first contact.
- **Cost guard:** only eligible chats, at most 768 KB per note, at most one transcription per message.

Migration: `20261205160000_voice_transcripts.sql`. Apply it before deploying.

## Satisfaction survey (2026-12-07)

**Survey** in the conversation header sends the customer a WhatsApp list message: a short thank-you, a "Rate your experience" button, and five options from ⭐⭐⭐⭐⭐ Excellent to ⭐ Poor. It is written in the language of the customer's latest message (Arabic when unclear).

- **When it can be sent.** Only within 24 hours of the customer's last message (WhatsApp's rule for non-template messages), at most once per conversation per 24 hours, and never to a blacklisted customer. A send that failed can be retried; one whose outcome is unknown is marked for review and never repeated. The button is greyed out with the reason when a survey cannot be sent.
- **Same guards as a staff reply.** `prepare_satisfaction_survey` checks tenant membership, the channel, both recipient allowlists and the request id before anything reaches Meta, then the normal manual-reply lifecycle settles it. Unlike Reply personally, it does not pause the assistant.
- **The answer.** The customer's tap arrives through the signed webhook. `record_survey_response` stores the rating before the message itself, and only when the sender is the surveyed customer on the same channel. The first rating is kept; a webhook replay is idempotent and later taps are ignored.
- **Reset.** Reset deletes the conversation's surveys and their ratings, so the 24-hour limit starts again and a new survey can be sent right away. The transcript, including the old survey message, is kept, and a late tap on the old survey is ignored. Migration: `20261210140000_reset_clears_surveys.sql`.
- **The assistant's reply.** When the assistant is on for the chat it sends a short thank-you that fits the score, without calling the AI model. An unknown or repeated tap gets no reply.
- **Low ratings.** A rating of 1 or 2 flags the conversation as **Low satisfaction rating** in Needs attention. The assistant stays on, and an existing issue is never overwritten.
- **In the inbox.** The header shows "Rated 4/5 ★★★★" or "Survey sent · No rating yet"; the survey and the tapped option appear in the transcript, and Conversation activity logs both.
- Migration: `20261207120000_satisfaction_surveys.sql`.

## Quick bursts of messages (2026-12-10)

Customers often split one thought over several messages ("01116657662", then "عماد"). The assistant answers the burst once:

- **Settle time.** A new message is answered after a 3-second settle time (`REPLY_SETTLE_MS`, passed to `claim_message_job`), so the rest of a quick burst arrives first.
- **Merging.** Earlier messages of the burst are skipped as superseded, and the latest is answered with all of their text, oldest first.
- **Late messages.** If the customer writes again while a reply is being prepared, that reply is dropped before anything is sent (`supersede_message_job`). The newer message is then answered with both texts.
- **What never merges.** Reactions and stickers never cause a drop. Only text messages from the last 5 minutes with no reply between them are merged.

Migration: `20261210120000_reply_batching.sql`. Until it is applied, the worker claims and replies as before.

## Who sent each outgoing message (2026-12-16)

Every outgoing bubble shows a tag next to its time:

| Tag | Meaning | How it is known |
| --- | --- | --- |
| **✦ AI** (green bubble) | The AI agent replied automatically | The message answers a specific customer message (`reply_to_message_id`) |
| **You** / the team member's name (blue bubble) | Sent from "Reply personally" in the dashboard | A `manual_reply_requests` row records who sent it |
| **Survey** (blue bubble) | Satisfaction survey sent from the dashboard | Interactive message with a dashboard request |
| **WhatsApp app** (blue bubble) | Typed by a person in IRAM's WhatsApp Business app | Ingested from the app's message echoes, with no dashboard request |

Names come from `conversation_reply_authors` (migration `20261216120000_reply_authors.sql`). The function is readable by any member of the same business and shows the dashboard username, or the part of an e-mail before "@". It never shows a full e-mail or anything from another business. A removed account shows as "Former team member". Without the function, dashboard replies from others show "Team member". If the reply records cannot be read at all, the messages still show, without tags.
