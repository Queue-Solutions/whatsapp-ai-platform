import { z } from 'zod';
import type { WhatsAppConnection } from '@/config/whatsapp-connections';

export const onboardingInput = z.object({
  code: z.string().min(10).max(4096),
  wabaId: z.string().regex(/^\d+$/).optional(),
  phoneNumberId: z.string().regex(/^\d+$/).optional(),
}).strict();
export type OnboardingConfig = {
  connection: WhatsAppConnection;
  wabaId: string;
  callbackUrl: string;
  redirectUri?: string;
};
export class OnboardingError extends Error {
  constructor(public readonly code: string, public readonly status = 409) { super(code); }
}

/** Completes only the existing, server-configured pilot. Never registers or migrates a number. */
export async function completeOnboarding(
  input: z.infer<typeof onboardingInput>, config: OnboardingConfig, fetcher: typeof fetch = fetch,
) {
  const { connection: c } = config;
  if ((input.wabaId && input.wabaId !== config.wabaId) || (input.phoneNumberId && input.phoneNumberId !== c.phoneNumberId)) {
    throw new OnboardingError('wrong_account');
  }
  const base = `https://graph.facebook.com/${c.graphVersion}`;
  async function graph(path: string, token: string, body?: object) {
    // Do not propagate provider errors: they can contain authorization codes or credentials.
    try {
      const response = await fetcher(`${base}/${path}`, {
        method: body ? 'POST' : 'GET', cache: 'no-store', redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch { throw new OnboardingError(body ? 'subscription_uncertain' : 'meta_access_failed', 502); }
  }
  let businessToken: string;
  try {
    const query = new URLSearchParams({ client_id: c.appId!, client_secret: c.appSecret, code: input.code, redirect_uri: config.redirectUri ?? '' });
    const response = await fetcher(`${base}/oauth/access_token?${query}`, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    if (!response.ok || typeof result.access_token !== 'string') {
      const error = result.error;
      const detail = Number.isSafeInteger(error?.code) ? `_${error.code}${Number.isSafeInteger(error.error_subcode) ? `_${error.error_subcode}` : ''}` : '';
      throw new OnboardingError(`authorization_exchange_failed${detail}`, 502);
    }
    businessToken = result.access_token;
  } catch (error) {
    if (error instanceof OnboardingError) throw error;
    throw new OnboardingError('authorization_exchange_failed', 502);
  }

  // Browser IDs alone are not trusted. Meta must place our configured phone in this account.
  const phones = await graph(`${config.wabaId}/phone_numbers?fields=id&limit=100`, businessToken);
  if (!Array.isArray(phones.data) || !phones.data.some((p: { id?: string }) => p.id === c.phoneNumberId)) {
    throw new OnboardingError('wrong_account');
  }
  const phonePath = `${c.phoneNumberId}?fields=id,status,platform_type,is_on_biz_app,webhook_configuration`;
  const phone = await graph(phonePath, businessToken);
  if (phone.is_on_biz_app !== true || phone.platform_type !== 'CLOUD_API' || phone.status !== 'CONNECTED') {
    throw new OnboardingError('coexistence_not_ready');
  }
  // The worker keeps its existing credential. Prove it can access this exact phone before claiming readiness.
  const runtimePhone = await graph(phonePath, c.accessToken);
  if (runtimePhone.id !== c.phoneNumberId) throw new OnboardingError('runtime_token_unavailable');
  const existing = await graph(`${config.wabaId}/subscribed_apps`, businessToken);
  const subscription = existing.data?.find((s: { whatsapp_business_api_data?: { id?: string } }) => s.whatsapp_business_api_data?.id === c.appId);
  if (subscription?.override_callback_uri && subscription.override_callback_uri !== config.callbackUrl) {
    throw new OnboardingError('callback_conflict');
  }
  const numberOverride = phone.webhook_configuration?.phone_number;
  if (numberOverride && numberOverride !== config.callbackUrl) throw new OnboardingError('callback_conflict');
  // Always include the override. A bare subscription POST would remove the existing scoped callback.
  const saved = await graph(`${config.wabaId}/subscribed_apps`, businessToken, {
    override_callback_uri: config.callbackUrl, verify_token: c.verifyToken,
  });
  if (saved.success !== true) throw new OnboardingError('subscription_uncertain', 502);
  const verified = await graph(`${config.wabaId}/subscribed_apps`, c.accessToken);
  if (!verified.data?.some((s: { whatsapp_business_api_data?: { id?: string }; override_callback_uri?: string }) =>
    s.whatsapp_business_api_data?.id === c.appId && s.override_callback_uri === config.callbackUrl)) {
    throw new OnboardingError('subscription_not_verified', 502);
  }
  // Business tokens never enter the browser, database, logs, or global state. Existing worker credentials remain in Vercel.
  return { setupVerified: true, liveDeliveryVerified: false };
}
