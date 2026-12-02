import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOnboardingState } from '../src/modules/whatsapp/onboarding-state';
const config = { connection: { tenantId: 'tenant', appSecret: 'private-secret', appId: '789', graphVersion: 'v26.0' }, configurationId: '321', wabaId: '123', callbackUrl: 'https://example.com/api/webhooks/whatsapp/pilot', redirectUri: 'https://example.com/api/dashboard/whatsapp-onboarding/callback' };
const mocks = vi.hoisted(() => ({ actor: vi.fn(), membership: vi.fn(), complete: vi.fn() }));
vi.mock('@/modules/whatsapp/onboarding-server', () => ({ onboardingConfig: () => config, onboardingActor: mocks.actor, onboardingCookie: '__Host-whatsapp_setup' }));
vi.mock('@/lib/supabase/client', () => ({ createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: mocks.membership }) }) }) }) }) }));
vi.mock('@/modules/whatsapp/onboarding', async importOriginal => ({ ...await importOriginal<typeof import('../src/modules/whatsapp/onboarding')>(), completeOnboarding: mocks.complete }));
import { POST } from '../src/app/api/dashboard/whatsapp-onboarding/start/route';
import { GET } from '../src/app/api/dashboard/whatsapp-onboarding/callback/route';
beforeEach(() => {
  vi.clearAllMocks(); mocks.actor.mockResolvedValue('admin');
  mocks.membership.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocks.complete.mockResolvedValue({ setupVerified: true, liveDeliveryVerified: false });
});
function callback(valid = true) {
  const state = createOnboardingState('admin', 'tenant', config.connection.appSecret);
  return new Request(`${config.redirectUri}?state=${valid ? state.nonce : 'forged'}&code=private-authorization-code`, { headers: { cookie: `__Host-whatsapp_setup=${state.cookie}` } });
}
describe('fixed redirect OAuth recovery', () => {
  it('uses the exact exchange redirect and an HttpOnly expiring state cookie', async () => {
    const response = await POST(new Request('https://example.com/api/dashboard/whatsapp-onboarding/start', { method: 'POST' }));
    const url = new URL((await response.json()).url);
    expect(url.searchParams.get('redirect_uri')).toBe(config.redirectUri);
    expect(url.searchParams.get('config_id')).toBe('321');
    expect(url.searchParams.has('scope')).toBe(false);
    expect(response.headers.get('set-cookie')).toContain('HttpOnly; Secure; SameSite=Lax; Max-Age=600');
    expect(mocks.actor).toHaveBeenCalledWith(expect.any(Request), 'tenant');
  });
  it('rejects forged state before Meta or database access', async () => {
    const response = await GET(callback(false));
    expect(await response.text()).toContain('invalid_state');
    expect(mocks.membership).not.toHaveBeenCalled(); expect(mocks.complete).not.toHaveBeenCalled();
  });
  it('rechecks admin access after authorization', async () => {
    mocks.membership.mockResolvedValue({ data: { role: 'viewer' }, error: null });
    const response = await GET(callback());
    expect(await response.text()).toContain('admin_required'); expect(mocks.complete).not.toHaveBeenCalled();
  });
  it('completes using only server configuration and never renders the code', async () => {
    const response = await GET(callback());
    expect(mocks.complete).toHaveBeenCalledWith({ code: 'private-authorization-code' }, config);
    const html = await response.text(); expect(html).toContain('"setupVerified":true'); expect(html).not.toContain('private-authorization-code');
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  });
});
