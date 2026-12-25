# Branch navigation and conversation continuations

The assistant asks whether the customer wants jewelry or BTC/bullion before branch navigation when their product choice is unknown. A greeting also asks this question. The latest explicit customer choice takes precedence over earlier choices. Assistant offers do not count as customer choices.

Jewelry directories display branch names and saved cities, followed by an invitation to select a branch. The branch editor now includes an optional city field; existing JSON branch records remain valid. Missing cities are not invented. For an unambiguous selected jewelry branch, the application returns its saved address and map link directly. Multiple branches in a city stay a directory. Missing map links are acknowledged explicitly.

BTC availability, service hours and phone numbers now come from the BTC switch and fields on each approved branch record. Maintenance eligibility and hours use the equivalent per-branch maintenance settings. General branch hours never substitute for either service schedule. Addresses come from the same branch record when the customer requests a selected branch's location. Directory requests hide addresses, phones and map links. BTC and maintenance directories and selected details are rendered directly from structured branch data without model generation. Existing FAQ-derived catalogs remain a rolling-deployment fallback only until every current branch record has the new switches saved.

Short replies accepting an offer resolve against the last assistant turn before retrieval. An acceptance of online links returns the relevant approved website/social links directly when available; an acceptance of branch help enters product routing. Contact collection does not treat online-shopping replies, common confirmations or known branch selections as names. History keeps a contiguous recent window of up to 16 messages and 9,000 UTF-8 bytes instead of skipping long replies and substituting older context.

The request byte ceiling is 22,000, below the existing 24,000 input-token allowance. Knowledge selection still checks the actual serialized request. The 650-token output allowance and durable reservations remain unchanged. Structured output limits prose to 1,000 characters, branch lines to 160 characters, and citations to supplied source labels. Link validation compares complete normalized approved URLs and handles Markdown delimiters and sentence punctuation.

The sidebar Blacklist indicator counts pending and kept blocks using authenticated membership RLS, fetching no message content. It refreshes every ten seconds, on window focus, and after a blacklist review. Removed blocks do not count; failed count requests show an unavailable indicator.

Read-only test-channel diagnostics on 2026-09-20 found four incomplete model responses, all using the full 650 output tokens, eleven invalid-source decisions and four unsupported-link decisions among the latest 108 AI requests. These counts identify failure categories, not the exact screenshot messages. No message bodies were read for these diagnostics. Regression tests use synthetic business records and conversation examples.

This change needs no SQL migration. It preserves existing chats, send deduplication, ambiguous-send handling, tenant isolation, test-number restrictions and the AI allowance. Hosted rollout and new test-number conversations are required to verify the changed model behavior in the running service.


## BTC continuity and silent recovery (2026-09-20)

Colloquial `سبايك` normalizes to `سبائك` throughout intent detection and branch routing. When the customer's recent context is BTC, asking for branches continues that choice instead of asking for jewelry/BTC again. BTC directories retain each enabled branch's own BTC working hours.

Arabic spellings of saved English branch and area names are normalized locally before matching, including `معادي`/Maadi and the common Korba, City Stars, Mivida, Kawthar, Nox, Arkan, ZIA, Kempinski and Senzo forms. A selection after the assistant's own jewelry/BTC directory heading retains that product context even when an earlier customer product word has fallen outside the bounded history. A unique selection returns the saved address and map deterministically without a model call, so retries or model inference cannot turn a known branch into a generic clarification or a false absence claim.

Collection, jewelry-viewing, website and social-account requests are fulfilled from approved FAQ URLs on the first request. This deterministic path does not make the customer confirm an offer in a second message, excludes map links, labels website/Instagram/Facebook destinations, and retains source-version validation before sending.

Technical failures never create customer-facing technical-error messages, including cached fallback decisions from earlier deployments. Recoverable model/network/validation failures get two additional internal attempts, with three- and seven-second silent backoffs, shorter response instructions and separate durable `:recovery:1` and `:recovery:2` reservations. All attempts retain normal budget accounting and source/link validation. If both attempts fail, or recovery cannot safely continue because of a permanent error, exhausted budget or still-running reservation, the application sends a fixed local continuity reply with no business claims. The inbound message is therefore not silently suppressed or marked as an unanswered AI reply. WhatsApp sends and uncertain send outcomes are never retried by this mechanism.

Legacy technical decisions passed directly to the repository still use the lease-validated suppression and dashboard-review path, so older deployments and cached records fail safely. The current strategy converts those decisions to the local continuity reply before persistence. Active complaints, existing reviews and human takeovers remain protected by the database send-intent checks. No new SQL migration or grant change is required.


## Structured service catalogs

The BTC switch is off by default. When enabled, the same branch must contain BTC working hours and a BTC phone number before it can be approved. The maintenance switch is also off by default and requires maintenance working hours when enabled. The assistant reads these values afresh on each request; no branch eligibility, service schedule or phone number is hardcoded.

BTC directory replies are built directly from enabled branch records with one conversational introduction and one selection instruction, and no street addresses, map links or phone directory. Identical BTC hours shared by every listed branch appear once after the names rather than under every branch. A branch-specific availability question answers for that branch, combines its own BTC phone/hours with its address and Maps URL, and merely offers the full directory on request. An ineligible branch receives the same concise treatment instead of triggering an unsolicited catalog. Maintenance replies similarly list only enabled branches and their own saved hours. Another branch's service fields are never substituted.

Incomplete enabled service settings require a knowledge review instead of falling back to the jewelry directory. Source IDs and versions accompany every deterministic reply for the existing pre-send tenant/publication checks. The rest of the model pipeline retains bounded recovery, while service directory/detail replies need no paid model call. No database migration is required because branch values are JSON.

## Live open-now answers

Questions such as “is this branch open now?” are answered locally from the active branch and the relevant general, BTC or maintenance schedule. The active branch advances when the customer explicitly names one, selects a directory number, or receives a unique branch-detail reply; a directory containing several branches never becomes active branch state. Conversation evidence is resolved before semantic rewrites, so an older classifier label cannot replace a newer selection. The current time is evaluated in the `Africa/Cairo` time zone, including Egypt daylight-saving changes. Parseable schedules produce an open/closed answer with the closing time or next reopening time; visits close to closing receive a restrained head-over-soon note. If a saved free-form schedule cannot be parsed safely, the assistant quotes it and declines to guess the live status.

## Nearest branches (2026-09-20)

Nearest/closest/near me/أقرب follow-ups now enter a dedicated location flow before branch-name matching or model generation. The immediate city/pin answer is an origin, not a branch selection. Unknown product intent is clarified first; the original nearest request or native pin survives that clarification. Generic words such as “city”, “town” and “new” cannot select a branch.

In AI mode, typed origins are semantically extracted from natural English, Arabic and misspelled sentences. The classifier returns an exact evidence span from the latest message and a corrected standalone place name. The backend accepts the correction only when the evidence really occurs in that message and both names remain textually similar. A bounded English/Arabic parser remains an outage fallback. Only the validated place name is sent to the geocoder, whose existing exact-name and single-result checks still reject similar businesses, conflicting places and unresolved text instead of guessing.

Native WhatsApp location payloads are range-validated and stored as a `geo:latitude,longitude` body with their original `location` message type through the unchanged authenticated, deduplicated ingestion path. Arbitrary location names/addresses are not retained. Text coordinates and HTTPS Google Maps pins are supported. Branches can save optional latitude/longitude together in the existing JSON record, or use actual place coordinates resolved from their saved Maps link. Viewport coordinates are not treated as pins. Short-link resolution checks every redirect against the Google Maps allowlist, has a five-second total deadline and at most four hops, and never forwards credentials.

City/area names are geocoded through a replaceable `LocationResolver`. `GEOCODER_URL` defaults to Photon’s public demo endpoint for this low-volume test-number foundation. Only the short location query and a bounding box derived from branch coordinates are submitted, never conversation history, customer identifiers or exact customer pins. It filters settlement types and requires one matching area name; ambiguity, throttling or unavailable geocoding asks for a pin. Photon has no availability guarantee; configure a dedicated Photon-compatible endpoint before scaling. Public map results and area lookups use bounded process-local caches. Reference: https://github.com/komoot/photon/blob/master/README.md and docs/api-v1.md.

Haversine distance sorts eligible branch coordinates. BTC and maintenance candidates come from their enabled per-branch settings; jewelry uses all approved branch records. Results show up to three names/cities/distances with a selection instruction, followed by the saved address, map and applicable service fields when selected. City-centre distances are marked approximate, and all results distinguish straight-line distance from driving distance/time. Missing coordinates are disclosed as incomplete coverage, never evidence of the globally nearest branch. Compared source versions are revalidated by the existing pre-send guard. No business coordinates, service eligibility or phone numbers are invented by the model.

The separate `202609200001_ai_capacity.sql` migration removes the obsolete $0.25 lifetime cap (NULL means uncapped) and supports 2,000 output tokens. This supersedes the historical capacity figures above; usage accounting, reservations, tenant isolation, uncertain-send handling and bounded model retries remain active.

## Catalog-driven semantic branch routing (2026-09-30)

Branch routing is based on the currently published branch catalog rather than fixed regional branch lists. The compact intent classifier receives each branch's label, name, city and address, and may select every relevant catalog label for a city or area. The backend combines a semantic directory selection with deterministic matches only when the semantic result contains every deterministic match; an explicit current branch or city therefore cannot be replaced by stale conversation context. Product context remains separate, so the same area can correctly yield different jewelry, BTC or maintenance sets.

Location matching now applies bounded typo tolerance to meaningful words from the live branch name, city and address. Canonical bilingual area equivalents remain normalization data, but customer misspellings do not require one-off entries. A request such as `fiftsh settlement` can therefore match the same published area records as `Fifth Settlement`, while unrelated short words and generic city terms cannot select a branch.

Structured city matches are categorical rather than relevance-ranked: when a requested city matches three approved branch records, all three remain in the result even if one address repeats the city name or contains more matching words. Exact saved branch-name matches still take priority, and address matching is used only when no structured city matches. Branches come from one approved English catalog. Arabic and English customer wording is normalized for matching, and the reply layer presents approved facts in the customer's language without maintaining a second branch record.

Plural continuations such as “both”, “send their locations”, `هما الاتنين` and `مواقعهم` resolve the branch identities in the most recent assistant directory and return every requested saved address and map link. For BTC and maintenance, those records are intersected with the enabled per-branch service settings before details are rendered. No address, branch membership or map link is produced by the model.

Branch directories are deliberately compact: they contain only a numbered branch name and saved city in dashboard order. Addresses, map links and phones appear only after the customer selects one branch, or explicitly asks for the details of multiple branches. Natural presentation corrections such as “just branch names”, “without addresses” and their Arabic equivalents keep the current product and branch context while switching back to the compact directory; they do not require a special command phrase.

The dashboard order is an explicit persisted property rather than an inference from creation time. Migration `202610040002_branch_order.sql` introduced ordering, and `202610120001_single_knowledge_catalog.sql` replaces its locale-scoped transaction with one owner/admin-only tenant transaction that accepts every branch exactly once. Dragging a saved branch or pressing its up/down controls writes the full order immediately; the next assistant request loads it without a restart. New branches are appended automatically. Missing legacy order values still fall back to the stable loaded order during a rolling deployment.

A number reply is resolved against the most recent numbered branch directory still present in the retained conversation window before semantic intent classification. That directory remains authoritative after an earlier numbered selection has returned branch details, so a later number selects the corresponding different branch instead of reusing the first selection or rebuilding the full list. Out-of-range numbers are clarified rather than guessed.

Deterministic branch replies lead with a short answer fitted to the actual request: all-branch directories say that they contain all branches, city-scoped directories name that city, and selected details name the chosen branch. They do not prepend a mandatory acknowledgment, claim the customer asked about “this area” when no area was supplied, or repeat “I understand you’re looking…” as a stock phrase. General model-generated replies follow the same direct-answer rule while retaining grounded-source validation.

Direct rendering no longer depends on a finite allowlist of acceptable sentence words. It distinguishes branch navigation from product-availability questions by intent and grammar, which allows ordinary Arabic/English questions about any city while preventing a product question that merely names a branch from being replaced by its address. Regression coverage includes New Cairo/Tagamo3 jewelry and BTC, Hurghada, misspelled English areas, bilingual city aliases, plural multi-location follow-ups and stale-classifier protection. This change needs no SQL migration.

Personal follow-up tickets no longer disable branch assistance. Once contact collection is complete, the assistant can continue answering normal branch and service questions while the ticket remains visible to staff. Another request for a representative reuses the active ticket, and a delayed-contact complaint receives a calm acknowledgment without creating a duplicate or claiming an action that did not occur. Migration `202610110002_continuous_ticket_assistant.sql` retires the customer cancellation command and its live queue marker while preserving transcripts and historical audit data.

## Reply-quality pass (December 2026)

- **Conversation language.** The strategy pins the customer's language once, from the customer's own wording, before any classifier rewrite. Latin brand or branch names inside an Arabic sentence, digit-only picks, location pins and media inherit the latest worded customer message. Contact-form answers keep the form's language. Arabic service schedules are rendered from the saved English hours by fixed word mapping only; if any English word would remain, the saved text is quoted unchanged.
- **Maintenance switch.** When at least one branch record has `maintenanceEnabled`, the structured maintenance catalog is used and a branch with no saved switch is treated as off. Hours shared by every listed branch appear once. “Which branches?” after a maintenance answer stays in maintenance context, and a pick from a maintenance list returns that branch's details with its maintenance hours.
- **Area matching tiers.** Deterministic matches are tiered: branch name, city, or address. A broader semantic selection is accepted only when the deterministic match came from an address; a named branch or city is never widened by the classifier (for example Tagamo3 returns only the New Cairo branches).
- **Single-branch areas** answer “Yes — we have a branch in X” with the branch detail instead of a one-item list. A named area with no BTC/maintenance branch shows that area's branches and states the service is not available there, rather than reusing an earlier active branch.
- **Nearest branch.** Branches without map coordinates are placed approximately, at the average of pinned branches in the same saved city or at the geocoded city centre, and are marked approximate. Results are sorted by distance.

## Branch locations and typed places (2026-12-10)

- **Exact branch coordinates.** Each branch has an "Exact location (coordinates)" field in the dashboard. It fills itself from the Google Maps link when the link contains coordinates (`POST /api/dashboard/branch-location` follows Google Maps hosts only). Links shared from the Google Maps phone app usually open a place page without coordinates; the form then asks for them. In Google Maps, long-press the branch and copy the two numbers.
- **The customer's own city.** When the customer names the city or name of exactly one branch, and that branch has no exact coordinates, that branch is the answer. Before, it was dropped from the distance ranking and a branch in another city was offered.
- **Typed places.** The classifier's approximate centre of a place quoted from the customer's own words is used before the public geocoder (Photon). Photon is asked only when the classifier gives no position. OpenStreetMap often lacks Egyptian districts, stores them twice, or misreads names like "الساحل" and Franco-Arabic spellings, and the public Photon server blocks bursts of requests. Before the classifier runs, a typed place is not sent to Photon at all.
- **Non-text messages.** Reactions and stickers receive no reply. Voice notes, images and other media get a short request to write the question in text.
- **Follow-up tickets.** Standalone “no / لا / لاء” declines contact collection. A complaint about an open ticket gets an apology plus confirmation that the request is already with the IRAM team, without creating a duplicate ticket.

## Nearest-branch continuity and regions (2026-12-04)

- **The original request survives clarifications.** When the customer answers our product question ("jewelry or BTC?") or our location question, the flow walks back through those questions to the original nearest-branch request and reuses the place named there. Example: "nearest branch to Obour" → "jewelry" goes straight to the ranking. It asks for the place again only when none was ever given.
- **Our own questions are always recognised.** The location-question detector covers every clarification text the nearest flow sends, in both languages. A test generates each one and checks the follow-up is treated as an answer.
- **Place extraction is phrase-based, not word-listed.**
  - It takes the place after a proximity phrase: "nearest branch to X", "اقرب فرع (مجوهرات) لمدينة X", "للساحل".
  - It also takes the place after any location preposition. The last preposition that names a place wins, so a leading "من اقرب فرع" never hides it.
  - Pronouns ("ليا"), particles ("لو") and product words ("للمجوهرات") are not treated as places.
- **Bare product choices only.** A reply counts as a product choice only if it contains nothing but the product and filler ("jewelry please", "عايز سبائك بس"). A message that also names a place, "nearest" or a question is a new request. So "اقرب فرع مجوهرات لمدينة العبور" is never turned into the full jewelry directory, even right after a menu that lists both products.
- **Deferred clarification.** If a continued request's place can't be resolved locally, the semantic classifier runs before the customer is asked again.
  - The classifier may take the origin evidence from the original request.
  - The backend still requires that evidence to appear in the customer's own messages. Attached Arabic prefixes are ignored ("للساحل" contains "الساحل").
- **Wider places.**
  - The geocoder now accepts governorates, regions, neighbourhoods and similar named places.
  - It ignores the Arabic definite article when comparing names.
  - It caches confirmed results for a day.
- **Regions with no single map place.** Some regions, such as الساحل الشمالي, have no single map place. For these, the classifier returns an approximate centre (`originLatitude`, `originLongitude`; contract `v4`). It is used only when all of these hold:
  - the geocoder found nothing;
  - the place is quoted from the customer;
  - the point lies within 3° of the business's own branches.

  The reply says the distances are from the approximate area centre. Branch facts still come only from the dashboard.

## Arabic branch names (2026-12-06)

Arabic conversations show each branch by its Arabic name and area, formatted `name - area`, for example `ارم زيا - القاهرة الجديدة` or `TJH ميفيدا - القاهرة الجديدة`. English conversations keep `IRAM ZIA — New Cairo`.
- **Data, not code.** Each branch has two dashboard fields: **Arabic name** (`nameAr`) and **Arabic city or area** (`cityAr`). The house rule is IRAM → ارم and TJH stays TJH, but the saved value is used exactly as typed. A blank field falls back to the English value.
- **Required to approve.** A branch whose name is not already Arabic cannot be approved without its Arabic name, nor without its Arabic area when it has an area. Drafts can still be saved. This stops a published branch from appearing in English inside an Arabic chat.
- **One formatter.** `src/modules/ai/branch-names.ts` (`branchName`, `branchArea`, `branchTitle`) is used by every branch reply: jewelry directories and details, BTC directories and details, maintenance, nearest branch, opening hours and branch services. Approved catalog spellings are kept in English replies.
- **Brand style.** The brand in ordinary sentences is still written IRAM. Saved Arabic names are marked internally (Unicode isolates) so the formatter keeps "ارم زيا" as saved; the markers are removed before sending. Model-written text is marked the same way (`protectBranchNames`).
- **AI replies.** The model receives each branch's `display` line in the reply language and is told to write directory lines exactly as given. Prompt version `approved-knowledge-v23-gpt-5.4-mini`.
- **Right-to-left layout.** WhatsApp picks a line's direction from its first letter. An Arabic line that starts with a Latin word (TJH, BTC, IRAM), including after a list number, gets an invisible right-to-left mark after the number. A fully English list item in an Arabic reply gets it too, while bilingual messages keep their English part left to right.
- **Matching.** Customers can type the Arabic name or area; `nameAr` and `cityAr` are matched like the English values, and numbered picks from an Arabic list resolve to the same branch.
- No database migration: the fields live in the existing branch JSON.

## Products the customer names (2026-12-06)

The customer's own words decide the product. When the latest message names exactly one product (BTC, bullion, gold bars or coins, سبائك, جنيهات دهب; or jewelry, مجوهرات), that product is used, even if the classifier carried the previous product forward from earlier in the chat. The classifier's product is used only when the message names none, and the "jewelry or BTC?" question is asked only when neither the message nor the conversation settles it, or when the customer names both. When the classifier's rewritten query still names the old product, the customer's own words are used for branch matching instead. Voice-note transcripts follow the same rule.

## Details the customer asks for (2026-12-06)

When the customer asks for one detail of a branch (its hours, phone or location, in any wording such as "مواعيده ايه؟" or "what time does it open?"), their own words decide which detail the reply gives (`requestedDetail`). The classifier may label the question as a general branch question and rewrite it; the rewrite keeps the requested detail, so the hours are answered the first time instead of the location card being sent again.

## Product lines and wording (2026-12-10)

IRAM's rule: **BTC is only gold bars (سبائك) and gold coins** (جنيه ذهب، نص جنيه، ربع جنيه). Every other item is jewelry, including engagement sets (شبكات), wedding bands (دبل), rings, chains (سلاسل), bracelets (انسيال، أساور), earrings (حلقان), tennis pieces (تونزات), necklaces (كوليهات), pendants (تعليقة) and charms (شارمز).

- `explicitProduct` recognises all of these, with Arabic articles, plurals and common suffixes. The classifier and the answer model get the same rule, so a customer who names any item is never asked "jewelry or BTC?". The question is asked only when a request names nothing and the answer depends on the product (for example "where are your branches?").
- The product line is called **"BTC products" / "منتجات BTC"** (or "BTC gold bars" / "سبائك BTC"), never "bullion" or "BTC والسبائك".
- The answer model (prompt `approved-knowledge-v24-gpt-5.4-mini`) may cite an approved source only when it answers the same topic as the question. It must not, for example, answer a shipping question with the appointments FAQ; without a matching source it reports a knowledge gap.

## Price and product questions (2026-12-10)

Prices change daily and stock differs by branch, so a **sales advisor at the customer's nearest branch** confirms both (`sales-enquiry.ts`).

1. **The question.** A price question (detected in the customer's words, or `price_enquiry` from the classifier), or a question whether IRAM has a specific item (`product_enquiry`), gets one reply with three parts:
   - why a branch confirms it;
   - the official website from the approved sources (with "order online with delivery" only when an approved source mentions shipping or ordering);
   - "which branch is closest to you?" with the numbered branch list.

   Gold bar and coin prices list only BTC branches and leave out the website. A gold-coin availability question is answered from the BTC branches as before.
2. **The pick.** The customer replies with a number, a branch name, or an area. An area with several branches gets a shorter list. A new question is answered normally.
3. **The ticket.** Picking a branch opens a personal follow-up:
   - The reply names the branch ("مسؤول المبيعات في … هيتواصل معاك"), then collects the name and phone as usual.
   - The ticket summary holds the customer's question and the branch, for example: `طلب سعر: «بكام الشبكة؟». الفرع المطلوب: ارم زيا - القاهرة الجديدة`.
   - The summary is shown in the Inbox and copied to the Microsoft List.

   A question that already names a branch opens the ticket at once. While another ticket is open, it is kept rather than replaced.

## Tickets name the branch (2026-12-10)

Every new ticket (callback request, complaint, unanswered question) adds the branch the customer is asking about to its summary (`withTicketBranch`). Unless the summary already names that branch, it uses one of these:

- the number the customer just picked from a list;
- the one branch named in their latest message or the last few turns.

When several branches match, none is guessed. The classifier is also told to name the item and branch in its summary.

## Service-wide questions and repeated replies (2026-12-12)

- **A detail question that names no branch** ("مواعيد ال BTC ايه؟", "what time do you open?", "maintenance hours?") is answered from the branches that offer that service. If they all share the value, the reply gives it once. If two or three groups differ (for example the Hurghada branches), the reply lists each group. The assistant asks "which branch?" only when the detail really is branch-specific (BTC phone numbers, addresses, many different hours). Code: `src/modules/ai/shared-branch-detail.ts`.
- **"What is BTC?" detection** now requires the question to be about BTC itself. "ايه فروع ال BTC؟" (which BTC branches?) and "what is the BTC phone number?" go to the classifier like any other question. Before, they skipped it, reached the answer model as a definition question and could open a personal follow-up.
- **Availability at the branch just shown** ("عندهم سبايك وجنيهات دهب؟", "do they sell gold coins there?") gets a short yes or no with the branch's BTC phone for stock and prices. It does not resend the detail block. The classifier's `product_enquiry` intent counts as an availability question, so new wordings work without new regexes.
- **No verbatim repeats.** If a template reply would be identical to the previous assistant message for a new customer message, the answer model writes a fresh reply instead. It uses a separate `:fresh` ledger key and an instruction not to repeat. Picking the same number again or saying "ok" may still repeat. If the fresh attempt fails, the original reply is kept.
- `tests/fixtures/iram-catalog.ts` mirrors the IRAM catalog shape (with fictional phones) so real conversations can be replayed in tests.

## Conversation rules from the December 2026 chat review

- **The branch being discussed.** A detail question without a branch name ("مواعيده ايه؟", "is it open?", "price also?") right after one branch's details is about that branch. Wording about all branches ("فروعكم") still gets the answer for every branch.
- **Maintenance.** "الورشة" / "workshop" means maintenance. "Is it open today?" gets a direct yes or no in Cairo time above the hours, when every branch gives the same answer.
- **Rejected products.** "BTC not jewelry" and "مش عايزه BTC عايزه ألماس" select the product the customer wants. A product they reject is not taken from earlier messages. Small spelling mistakes in product names are accepted.
- **Named coins and bars.** A specific item ("stitch coin 8 gm") is a product enquiry that a BTC branch's sales advisor confirms.
- **Distance.** "How far is this branch from me?" uses the location shared earlier in the conversation and answers for that branch only.
- **Contact form.** A number typed after a numbered list picks from the list. It is not read as a phone number.
- **Unconfirmed facts.** The reply first says the information is not confirmed, then asks for contact details. With a ticket already open, the question or complaint is added to that ticket and the customer is not asked for their details again.
- **Language.** A short message made only of product, service or branch terms ("btc", "technical care") keeps the conversation's language.
- **WhatsApp events.** Edited and deleted messages get no reply.
