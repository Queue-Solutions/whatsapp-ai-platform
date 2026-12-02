import { describe, expect, it, vi } from 'vitest';
import { completeOnboarding, onboardingInput } from '../src/modules/whatsapp/onboarding';
import type { OnboardingConfig } from '../src/modules/whatsapp/onboarding';
const config: OnboardingConfig = {
  wabaId: '123', callbackUrl: 'https://example.com/api/webhooks/whatsapp/pilot',
  connection: { mode: 'pilot', tenantId: 'tenant', phoneNumberId: '456', appId: '789',
    appSecret: 'private-app-secret', accessToken: 'existing-worker-token', verifyToken: 'private-verify-token',
    graphVersion: 'v27.0', recipients: [], sendEnabled: false },
};
const input = { code: 'private-authorization-code', wabaId: '123' };
const phone = { id: '456', is_on_biz_app: true, platform_type: 'CLOUD_API', status: 'CONNECTED' };
const subscription = { data: [{ whatsapp_business_api_data: { id: '789' }, override_callback_uri: config.callbackUrl }] };
function provider(results: unknown[]) {
  return vi.fn<typeof fetch>().mockImplementation(async () => {
    const result = results.shift();
    if (result instanceof Error) throw result;
    return Response.json(result);
  });
}
function responses(): unknown[] { return [{ access_token: 'ephemeral-business-token' }, { data: [{ id: '456' }] }, phone, phone, subscription, { success: true }, subscription]; }
describe('existing-pilot coexistence completion', () => {
  it('exchanges the code, preserves the override and verifies using the worker token', async () => {
    const fetcher = provider(responses());
    const result = await completeOnboarding(input, config, fetcher);
    expect(result).toEqual({ setupVerified: true, liveDeliveryVerified: false });
    const exchangeUrl = new URL(String(fetcher.mock.calls[0][0]));
    expect(exchangeUrl.searchParams.has('redirect_uri')).toBe(true);
    expect(exchangeUrl.searchParams.get('redirect_uri')).toBe('');
    const writes = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe('https://graph.facebook.com/v27.0/123/subscribed_apps');
    expect(JSON.parse(writes[0][1]!.body as string)).toEqual({ override_callback_uri: config.callbackUrl, verify_token: config.connection.verifyToken });
    expect(fetcher.mock.calls.at(-1)?.[1]?.headers).toEqual({ Authorization: 'Bearer existing-worker-token' });
    expect(JSON.stringify(result)).not.toMatch(/token|private/);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/register'))).toBe(false);
  });
  it('binds a fixed redirect identically in the token exchange', async () => {
    const fetcher = provider(responses());
    await completeOnboarding(input, { ...config, redirectUri: 'https://example.com/api/dashboard/whatsapp-onboarding/callback' }, fetcher);
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('redirect_uri')).toBe('https://example.com/api/dashboard/whatsapp-onboarding/callback');
  });
  it('supports authorization-only recovery without trusting browser asset IDs', async () => {
    const fetcher = provider(responses());
    await expect(completeOnboarding({ code: input.code }, config, fetcher)).resolves.toEqual({ setupVerified: true, liveDeliveryVerified: false });
    expect(fetcher.mock.calls[1][0]).toContain('/123/phone_numbers');
  });
  it('rejects a different tenant account before exchanging any code', async () => {
    const fetcher = provider([]);
    await expect(completeOnboarding({ ...input, wabaId: '999' }, config, fetcher)).rejects.toMatchObject({ code: 'wrong_account' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires Meta evidence that the configured phone belongs to this account', async () => {
    const fetcher = provider([{ access_token: 'token' }, { data: [{ id: '999' }] }]);
    await expect(completeOnboarding(input, config, fetcher)).rejects.toMatchObject({ code: 'wrong_account' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([{ ...phone, platform_type: 'ON_PREMISE' }, { ...phone, status: 'DISCONNECTED' }, { ...phone, is_on_biz_app: false }])('does not subscribe or register an unready phone: %j', async value => {
    const fetcher = provider([{ access_token: 'token' }, { data: [{ id: '456' }] }, value]);
    await expect(completeOnboarding(input, config, fetcher)).rejects.toMatchObject({ code: 'coexistence_not_ready' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('preserves a conflicting existing callback without writing', async () => {
    const values = responses(); values[4] = { data: [{ whatsapp_business_api_data: { id: '789' }, override_callback_uri: 'https://other.example/webhook' }] };
    const fetcher = provider(values);
    await expect(completeOnboarding(input, config, fetcher)).rejects.toMatchObject({ code: 'callback_conflict' });
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  it('does not blindly retry an uncertain subscription mutation', async () => {
    const values = responses(); values[5] = new Error('private-provider-data');
    const fetcher = provider(values);
    await expect(completeOnboarding(input, config, fetcher)).rejects.toMatchObject({ code: 'subscription_uncertain' });
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
  it('exposes only numeric Meta exchange reasons, never its message', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 100, error_subcode: 36008, message: 'secret-value' } }, { status: 400 }));
    await expect(completeOnboarding(input, config, fetcher)).rejects.toThrow('authorization_exchange_failed_100_36008');
  });
  it('does not expose provider exchange errors', async () => {
    const fetcher = provider([new Error('private-provider-data')]);
    await expect(completeOnboarding(input, config, fetcher)).rejects.toThrow('authorization_exchange_failed');
  });
  it('rejects forged completion fields and missing authorization', () => {
    expect(onboardingInput.safeParse({ wabaId: '123', code: '' }).success).toBe(false);
    expect(onboardingInput.safeParse({ ...input, tenantId: 'other' }).success).toBe(false);
  });
});
