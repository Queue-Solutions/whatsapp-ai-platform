import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
const stateSchema = z.object({ userId: z.string().min(1), tenantId: z.string().min(1), nonce: z.string().regex(/^[\w-]{43}$/), expires: z.number().int() }).strict();
export function createOnboardingState(userId: string, tenantId: string, secret: string, now = Date.now()) {
  const state = { userId, tenantId, nonce: randomBytes(32).toString('base64url'), expires: now + 600000 };
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url');
  return { nonce: state.nonce, cookie: `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}` };
}
export function verifyOnboardingState(cookie: string, nonce: string, secret: string, now = Date.now()) {
  try {
    const [payload, signature, extra] = cookie.split('.');
    if (!payload || !signature || extra) return null;
    const expected = createHmac('sha256', secret).update(payload).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const state = stateSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
    if (state.nonce !== nonce || state.expires <= now || state.expires > now + 600000) return null;
    return state;
  } catch { return null; }
}
