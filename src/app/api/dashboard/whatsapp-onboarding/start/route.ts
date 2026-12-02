import { createOnboardingState } from '@/modules/whatsapp/onboarding-state';
import { onboardingActor, onboardingConfig, onboardingCookie } from '@/modules/whatsapp/onboarding-server';
import { OnboardingError } from '@/modules/whatsapp/onboarding';
export const runtime = 'nodejs';
export async function POST(request: Request) {
  try {
    const config = onboardingConfig();
    // Never allow a preview deployment to change the stable production callback.
    if (new URL(request.url).origin !== new URL(config.redirectUri).origin) throw new OnboardingError('production_origin_required', 403);
    const actor = await onboardingActor(request, config.connection.tenantId!);
    const state = createOnboardingState(actor, config.connection.tenantId!, config.connection.appSecret);
    const url = new URL(`https://www.facebook.com/${config.connection.graphVersion}/dialog/oauth`);
    url.search = new URLSearchParams({ client_id: config.connection.appId!, config_id: config.configurationId,
      response_type: 'code', override_default_response_type: 'true', redirect_uri: config.redirectUri,
      state: state.nonce, display: 'popup', extras: JSON.stringify({ setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' }) }).toString();
    return Response.json({ url: url.toString() }, { headers: { 'Cache-Control': 'no-store',
      'Set-Cookie': `${onboardingCookie}=${state.cookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600` } });
  } catch (error) {
    return Response.json({ error: error instanceof OnboardingError ? error.code : 'setup_unavailable' },
      { status: error instanceof OnboardingError ? error.status : 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
