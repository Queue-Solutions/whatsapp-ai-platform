import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getUser: vi.fn(), membership: vi.fn(), complete: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: mocks.getUser }, from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: mocks.membership }) }) }) }) }) }));
vi.mock('@/config/whatsapp-connections', () => ({ readPilotConnection: () => ({ tenantId: 'trusted-tenant', phoneNumberId: '456' }) }));
vi.mock('@/modules/whatsapp/onboarding', async importOriginal => ({ ...await importOriginal<typeof import('../src/modules/whatsapp/onboarding')>(), completeOnboarding: mocks.complete }));
import { POST } from '../src/app/api/dashboard/whatsapp-onboarding/route';
function request(origin = 'https://example.com', authorization = 'Bearer dashboard-session', extra = {}) {
  return new Request('https://example.com/api/dashboard/whatsapp-onboarding', { method: 'POST', headers: { origin, authorization }, body: JSON.stringify({ code: 'authorization-code', wabaId: '123', ...extra }) });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('WHATSAPP_PILOT_WABA_ID', '123');
  vi.stubEnv('WHATSAPP_PILOT_WEBHOOK_URL', 'https://example.com/api/webhooks/whatsapp/pilot');
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'admin' } }, error: null });
  mocks.membership.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocks.complete.mockResolvedValue({ setupVerified: true, liveDeliveryVerified: false });
});
describe('onboarding authorization boundary', () => {
  it('requires same-origin requests', async () => {
    expect((await POST(request('https://attacker.example'))).status).toBe(403);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });
  it('requires a verified dashboard session', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: {} });
    expect((await POST(request())).status).toBe(401);
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it.each([null, { role: 'viewer' }])('rejects non-admin membership %j', async data => {
    mocks.membership.mockResolvedValue({ data, error: null });
    expect((await POST(request())).status).toBe(403);
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it('rejects browser-supplied tenant or callback overrides', async () => {
    expect((await POST(request(undefined, undefined, { tenantId: 'other' }))).status).toBe(400);
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it('returns only verified setup metadata', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ setupVerified: true, liveDeliveryVerified: false });
    expect(mocks.complete.mock.calls[0][1]).toMatchObject({ wabaId: '123', connection: { tenantId: 'trusted-tenant' } });
  });
  it('does not expose unexpected provider or credential errors', async () => {
    mocks.complete.mockRejectedValue(new Error('secret-value'));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('secret-value');
  });
});
