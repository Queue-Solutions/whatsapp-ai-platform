# Completing the existing pilot setup

A new coexistence signup normally returns a code and `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` with a Messaging account ID. Existing own-business authorization may return only the code. Neither a code nor any browser FINISH event proves coexistence: the server resolves the configured account independently and requires live Meta evidence. If session IDs are returned, they must match that configured account. The authenticated server endpoint exchanges the code, checks the server-configured phone/account, checks Cloud API coexistence, and re-verifies the scoped callback. No number registration, migration, deletion, history import, message send, or permission-review submission occurs.

## Deployment configuration

In addition to the existing pilot environment, configure:

- `WHATSAPP_PILOT_WABA_ID`: the existing Messaging account ID (IRAM: `2330005947222123`).
- `WHATSAPP_PILOT_WEBHOOK_URL`: the stable production URL (IRAM: `https://whatsapp-ai-platform-dev.vercel.app/api/webhooks/whatsapp/pilot`). Never point this at a preview deployment.
- `WHATSAPP_PILOT_CONFIG_ID`: the existing Facebook Login for Business configuration. Verify that it uses the supported Embedded Signup v4 configuration with Cloud API and Business app onboarding. Meta selects v4 through the configuration; `sessionInfoVersion: '3'` is the documented session-event format, not the Embedded Signup product version. Creating/updating a login configuration is distinct from requesting App Review. Do not add unapproved permissions or other products.

The endpoint permits only verified owners/admins of the configured pilot tenant. Account IDs from the browser cannot select another tenant or number. Existing worker credentials stay in Vercel; the exchanged business token is used only within this request and is never returned, persisted or logged. This is recovery for an existing configured pilot, not a general credential-provisioning service for new tenants. If the worker credential cannot access the account, setup fails and must not be presented as complete.

The subscription write always includes the configured override URL and verification token. Existing conflicting account/phone callbacks stop the flow rather than being overwritten. A timeout on that write is an uncertain outcome: inspect the subscription before retrying. The exchanged code is single-use; do not blindly replay failed exchanges.

## Verification

Successful setup requires Meta to report CONNECTED, CLOUD_API and is_on_biz_app=true, the expected account to contain the phone, and a read-back confirming our app and scoped callback. This does not prove live delivery. After deployment and completion, send a fresh approved tester message and confirm the webhook POST, stored inbound message and Inbox update. If no POST arrives, investigate Meta event delivery/routing; do not reset the number or claim the dashboard is repaired.

Primary-device consent is still required by Meta's coexistence flow. Never claim that this patch bypasses it or guarantees no review requirement. Existing chats and phone-app access must be preserved.

References:
- https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/
- https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider
- https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/version-4

## Fixed OAuth redirect

The recovery UI now starts a server-authorized Facebook Login dialog with the fixed production redirect `/api/dashboard/whatsapp-onboarding/callback`. Add the exact HTTPS production URL to Meta Facebook Login for Business > Settings > Valid OAuth Redirect URIs. Do not disable strict redirect checking or add wildcards. The start endpoint authenticates a configured-tenant admin and sets a signed HttpOnly Secure ten-minute state cookie. The callback verifies state, rechecks current membership, exchanges the single-use code with the exact same redirect URI, and runs the existing account checks. Only a safe result is posted to the opener; authorization codes and tokens are never rendered or logged by application code. No extra scopes are requested.
