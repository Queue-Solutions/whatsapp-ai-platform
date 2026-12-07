# Microsoft List export

When the assistant has collected a customer's **name and mobile** for a personal follow-up, it adds a row to the business's Microsoft List. This covers four kinds of request:

- callback requests;
- complaints;
- questions it could not answer;
- job applications.

## What a row contains

| Column | Value |
|---|---|
| Title | Callback request / Complaint / Unanswered question / Job application |
| Customer Name | The name the customer gave |
| Mobile | Egyptian mobiles as `01XXXXXXXXX`, others as `+<country code>…` |
| Request Date | When the details were complete |
| Request Details | The assistant's short summary of the request (plus the desired role for job applications) |

Columns are matched by the names staff see. That way a list made in the Microsoft Lists app works, even though its internal names look like `field_1`. Full message texts are never sent.

## How it works

- **Queue.** When a follow-up becomes ready, a database trigger queues one row (`list_exports`) in the same transaction. The same request is never queued twice.
- **Sending.** The worker adds queued rows after it has sent customer replies. A failure here never affects replies.
- **Failures.**
  - A failure that wrote nothing is retried with growing delays, up to 8 attempts. This covers sign-in problems, missing access, throttling, a missing column, and a rejected value.
  - When the result is unknown (a timeout, or a Microsoft server error), the row is kept as `needs_review` and is **not** sent again, so the list never gets duplicates.
- **Switches.** The feature is off until **both** of these are set:
  1. the Vercel setting `MICROSOFT_LIST_ENABLED=true`;
  2. a row in `list_export_settings` with `enabled=true` for the business.
- **Privacy.** Only the service role can read the queue. No customer details, tokens or Microsoft responses are logged.

Migration: `20261209120000_microsoft_list_exports.sql`. The trigger does nothing until exporting is enabled for the business.

## One-time setup by the business's Microsoft 365 admin

The app gets access to **this one list only**, not the rest of SharePoint or OneDrive.

1. **Register the app.**
   - In the [Microsoft Entra admin center](https://entra.microsoft.com), go to **App registrations** and choose **New registration**.
   - Name: `Queue Solutions WhatsApp list export`. Supported accounts: **this organization only**. Leave the redirect URI empty.
   - Copy the **Application (client) ID** and the **Directory (tenant) ID**.
2. **Create a secret.** Go to **Certificates & secrets**, choose **New client secret** (12 months), and copy its **Value**. It is shown only once.
3. **Add the permission.**
   - Go to **API permissions** → **Add a permission** → **Microsoft Graph** → **Application permissions**.
   - Add **`Lists.SelectedOperations.Selected`**, then choose **Grant admin consent**.
   - Do **not** add `Sites.ReadWrite.All` or similar. Those would open every site to the app.
4. **Give the app write access to the list.** On its own, the permission gives the app no access to anything.
   - In [Graph Explorer](https://developer.microsoft.com/graph/graph-explorer), sign in as an admin with `Sites.FullControl.All`, then run these three requests:
   1. `GET https://graph.microsoft.com/v1.0/sites/egyptgoldeg-my.sharepoint.com:/personal/<folder>` (`<folder>` is the part of the list's address after `/personal/`). Copy `id`: this is the **site ID**.
   2. `GET https://graph.microsoft.com/v1.0/sites/<site ID>/lists?$select=id,displayName`. Copy the `id` of **Ai Vs WhatsApp**: this is the **list ID**.
   3. `POST https://graph.microsoft.com/v1.0/sites/<site ID>/lists/<list ID>/permissions` with this body:
      ```json
      {"grantedToV2":{"application":{"id":"<Application (client) ID>","displayName":"Queue Solutions WhatsApp list export"}},"roles":["write"]}
      ```
      The response should be `201 Created`.
   - Granting an app access to a list stops that list inheriting permission changes from its site. Everyone who can see the list keeps their access.
5. **Send the five values** to Queue Solutions through a password manager or another secure channel (not plain email or chat): directory (tenant) ID, client ID, client secret, site ID and list ID.

To remove access later, call `DELETE …/lists/<list ID>/permissions/<permission id>`, or delete the app registration.

**Note.** Microsoft's documentation describes list-level access for SharePoint lists, but does not say whether it applies to a list in someone's **personal OneDrive** (`-my.sharepoint.com`). The first test will confirm it. Two things favour a **SharePoint team site** for the long term:

- a team site is the documented setup;
- a list in a personal OneDrive is removed if that employee's account is deleted.

## Turning it on (Queue Solutions)

1. Add these Vercel environment variables (Production):
   - `MICROSOFT_LIST_ENABLED=true`
   - `MICROSOFT_ENTRA_TENANT_ID`
   - `MICROSOFT_GRAPH_CLIENT_ID`
   - `MICROSOFT_GRAPH_CLIENT_SECRET`
   - `MICROSOFT_LIST_SITE_ID`
   - `MICROSOFT_LIST_ID`

   Then redeploy.
2. Apply the migration, then enable the business:
   ```sql
   insert into public.list_export_settings(tenant_id,enabled) values('<tenant id>',true)
     on conflict (tenant_id) do update set enabled=true,updated_at=now();
   ```
3. Re-apply `supabase/operations/configure-pilot-worker.sql`, so the schedule also wakes the worker for due retries. Without it, retries run the next time a customer message arrives.
4. Test with a request from an approved test number. Then check the row in the list, and the result in `list_exports` (`state`, `error_code`).
