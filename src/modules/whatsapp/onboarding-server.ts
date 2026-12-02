import { createClient } from '@supabase/supabase-js';
import { readPilotConnection } from '@/config/whatsapp-connections';
import { OnboardingError } from './onboarding';
export const onboardingCookie = '__Host-whatsapp_setup';
export function onboardingConfig() {
  const connection = readPilotConnection();
  const wabaId = process.env.WHATSAPP_PILOT_WABA_ID ?? '';
  const callbackUrl = process.env.WHATSAPP_PILOT_WEBHOOK_URL ?? '';
  const configurationId = process.env.WHATSAPP_PILOT_CONFIG_ID ?? '';
  if (!connection?.tenantId || !/^\d+$/.test(wabaId) || !/^\d+$/.test(configurationId)
    || !/^https:\/\/[^?#]+\/api\/webhooks\/whatsapp\/pilot$/.test(callbackUrl)) throw new OnboardingError('setup_not_configured', 503);
  const redirectUri = `${new URL(callbackUrl).origin}/api/dashboard/whatsapp-onboarding/callback`;
  return { connection, wabaId, callbackUrl, configurationId, redirectUri };
}
export async function onboardingActor(request: Request, tenantId: string) {
  if (request.headers.get('origin') !== new URL(request.url).origin) throw new OnboardingError('invalid_origin', 403);
  const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) throw new OnboardingError('sign_in_required', 401);
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const user = await db.auth.getUser(token);
  if (user.error || !user.data.user) throw new OnboardingError('sign_in_required', 401);
  const membership = await db.from('tenant_memberships').select('role').eq('user_id', user.data.user.id).eq('tenant_id', tenantId).maybeSingle();
  if (membership.error || !membership.data || !['owner', 'admin'].includes(membership.data.role)) throw new OnboardingError('admin_required', 403);
  return user.data.user.id;
}
