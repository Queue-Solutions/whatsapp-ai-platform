import { randomBytes } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/client';
import { completeOnboarding, OnboardingError } from '@/modules/whatsapp/onboarding';
import { verifyOnboardingState } from '@/modules/whatsapp/onboarding-state';
import { onboardingConfig, onboardingCookie } from '@/modules/whatsapp/onboarding-server';
export const runtime = 'nodejs';
export const maxDuration = 60;
export async function GET(request: Request) {
  let result: { setupVerified: boolean; error?: string } = { setupVerified: false, error: 'setup_unavailable' };
  let origin = new URL(request.url).origin;
  try {
    const config = onboardingConfig();
    origin = new URL(config.redirectUri).origin;
    if (new URL(request.url).origin !== origin) throw new OnboardingError('invalid_origin', 403);
    const url = new URL(request.url);
    const cookie = request.headers.get('cookie')?.split(';').map(s => s.trim()).find(s => s.startsWith(`${onboardingCookie}=`))?.slice(onboardingCookie.length + 1) ?? '';
    const state = verifyOnboardingState(cookie, url.searchParams.get('state') ?? '', config.connection.appSecret);
    if (!state || state.tenantId !== config.connection.tenantId) throw new OnboardingError('invalid_state', 403);
    if (url.searchParams.has('error')) throw new OnboardingError('authorization_cancelled');
    const code = url.searchParams.get('code');
    if (!code || code.length > 4096) throw new OnboardingError('authorization_missing');
    // Recheck the actor's current role; a valid state must not preserve revoked admin access.
    const membership = await createAdminClient().from('tenant_memberships').select('role')
      .eq('tenant_id', state.tenantId).eq('user_id', state.userId).maybeSingle();
    if (membership.error || !membership.data || !['owner', 'admin'].includes(membership.data.role)) throw new OnboardingError('admin_required', 403);
    result = await completeOnboarding({ code }, config);
  } catch (error) { result = { setupVerified: false, error: error instanceof OnboardingError ? error.code : 'setup_unavailable' }; }
  const nonce = randomBytes(16).toString('base64');
  // Only safe result codes are rendered. Never render the URL, code, provider body or credentials.
  const payload = JSON.stringify({ type: 'WHATSAPP_SETUP_RESULT', ...result }).replaceAll('<', '\\u003c');
  return new Response(`<!doctype html><meta charset="utf-8"><title>WhatsApp setup</title><p>Setup check complete. Return to your setup window.</p><script nonce="${nonce}">history.replaceState(null,'',location.pathname);if(window.opener){window.opener.postMessage(${payload},${JSON.stringify(origin)});window.close();}</script>`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
      'Set-Cookie': `${onboardingCookie}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` },
  });
}
