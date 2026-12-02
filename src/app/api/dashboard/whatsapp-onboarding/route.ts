import { createClient } from '@supabase/supabase-js';
import { readPilotConnection } from '@/config/whatsapp-connections';
import { completeOnboarding, onboardingInput, OnboardingError } from '@/modules/whatsapp/onboarding';
export const runtime = 'nodejs';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'no-store' };
export async function POST(request: Request) {
  const reply = (error: string, status: number) => Response.json({ error }, { status, headers });
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply('invalid_origin', 403);
  const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return reply('sign_in_required', 401);
  if (Number(request.headers.get('content-length') ?? 0) > 8192) return reply('invalid_request', 400);
  try {
    const connection = readPilotConnection();
    const wabaId = process.env.WHATSAPP_PILOT_WABA_ID ?? '';
    const callbackUrl = process.env.WHATSAPP_PILOT_WEBHOOK_URL ?? '';
    if (!connection?.tenantId || !/^\d+$/.test(wabaId) || !/^https:\/\/[^?#]+\/api\/webhooks\/whatsapp\/pilot$/.test(callbackUrl)) {
      return reply('setup_not_configured', 503);
    }
    const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const user = await db.auth.getUser(token);
    if (user.error || !user.data.user) return reply('sign_in_required', 401);
    const membership = await db.from('tenant_memberships').select('role')
      .eq('user_id', user.data.user.id).eq('tenant_id', connection.tenantId).maybeSingle();
    if (membership.error || !membership.data || !['owner', 'admin'].includes(membership.data.role)) return reply('admin_required', 403);
    const raw = await request.text();
    if (raw.length > 8192) return reply('invalid_request', 400);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return reply('invalid_request', 400); }
    const input = onboardingInput.safeParse(body);
    if (!input.success) return reply('invalid_request', 400);
    return Response.json(await completeOnboarding(input.data, { connection, wabaId, callbackUrl }), { headers });
  } catch (error) {
    return reply(error instanceof OnboardingError ? error.code : 'setup_unavailable', error instanceof OnboardingError ? error.status : 503);
  }
}
