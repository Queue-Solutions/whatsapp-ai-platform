/**
 * Dashboard roles and username sign-in. Safe for the browser: no secrets here.
 *
 * Supabase signs people in by email, so a username is stored as an internal
 * address on a reserved domain that can never receive mail.
 */
export const USERNAME_DOMAIN='users.queuesolutions.invalid';
/** Roles an administrator can give a new dashboard user. */
export const dashboardRoles=['admin','agent'] as const;
export type DashboardRole=typeof dashboardRoles[number];
/** 3–32 characters: lowercase letters, digits, dot, dash or underscore, starting and ending with a letter or digit. */
export const usernamePattern=/^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/;
export type DashboardView='knowledge'|'inbox'|'blacklist'|'analytics'|'recommendations';
/** The only pages a non-administrator can open. */
export const agentViews:readonly DashboardView[]=['inbox','blacklist'];

export function normalizeUsername(value:string){return value.trim().toLowerCase();}
export function usernameEmail(username:string){return `${normalizeUsername(username)}@${USERNAME_DOMAIN}`;}
/** What to sign in with: an email address as typed, otherwise the username's account address. */
export function loginEmail(identifier:string){
  const value=identifier.trim();
  return value.includes('@')?value:usernameEmail(value);
}
export function isAdminRole(role:string|null|undefined){return role==='owner'||role==='admin';}
/** Owners and admins of any business get the full dashboard; everyone else only the agent pages. */
export function canOpenView(roles:readonly string[],view:DashboardView){
  return roles.some(isAdminRole)||agentViews.includes(view);
}
