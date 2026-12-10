# Dashboard users

Owners and admins see **+ New user** in the dashboard's top bar. It asks for a
role, a username and a password, and creates a sign-in for the business that is
selected in the form.

| Role | Opens |
| --- | --- |
| Admin (and the business owner) | The whole dashboard, including adding users |
| Not admin (`agent` in the database) | Inbox and Blacklist only |

- **Sign-in.** People sign in with their username or their email address.
  Supabase signs people in by email, so a username is stored as the address
  `<username>@users.queuesolutions.invalid`. That domain can never receive mail.
- **Server.** `POST /api/dashboard/users` (`src/modules/admin/dashboard-users.ts`)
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
