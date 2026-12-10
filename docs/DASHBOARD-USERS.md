# Dashboard users

Owners and admins see **User management** in the dashboard's top bar. It opens a
pop-up that lists everyone who can sign in to the business, with their role and
last sign-in.

- **Add user.** Asks for a role, a username and a password, and creates the sign-in.
- **Delete.** Removes the person's access at once. Their sign-in is deleted unless
  they still belong to another business. If replies or reviews they made still
  refer to the account, it is kept for that history instead: sign-in is
  permanently blocked and the username is freed. The owner and the signed-in
  admin themself cannot be deleted.

| Role | Opens |
| --- | --- |
| Admin (and the business owner) | The whole dashboard, including adding users |
| Not admin (`agent` in the database) | Inbox and Blacklist only |

- **Sign-in.** People sign in with their username or their email address.
  Supabase signs people in by email, so a username is stored as the address
  `<username>@users.queuesolutions.invalid`. That domain can never receive mail.
- **Server.** `GET`/`DELETE /api/dashboard/users` list and remove users. `POST /api/dashboard/users` (`src/modules/admin/dashboard-users.ts`)
  checks the caller's session, then their owner or admin role in that same
  business. It creates a confirmed account with the service role, then adds the
  membership. If the membership fails, the new account is removed again. The
  route never creates owners and never logs or returns the password.
- **Enforcement.** Migration `20261210130000_dashboard_roles.sql` limits these
  to owners and admins:
  - analytics, AI recommendations and their rows;
  - switching the assistant on or off.

  It also lets agents review the Blacklist. Hiding menu items is only a
  convenience: the database refuses an agent who calls these directly.
- **Passwords.** Usernames are 3–32 lowercase letters, digits, dots, dashes or
  underscores. Passwords are 8–72 characters. An admin shares the details with
  the new user directly.
