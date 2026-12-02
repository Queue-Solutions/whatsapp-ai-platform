import { describe, it, expect } from 'vitest';
import { createOnboardingState, verifyOnboardingState } from '../src/modules/whatsapp/onboarding-state';
const secret = 'server-only-app-secret';
describe('OAuth recovery state', () => {
  it('binds an expiring browser nonce to the authenticated actor and configured tenant', () => {
    const state = createOnboardingState('admin', 'tenant', secret, 1000);
    expect(verifyOnboardingState(state.cookie, state.nonce, secret, 1001)).toMatchObject({ userId: 'admin', tenantId: 'tenant' });
  });
  it('rejects a different browser nonce', () => {
    const state = createOnboardingState('admin', 'tenant', secret, 1000);
    expect(verifyOnboardingState(state.cookie, 'other-browser', secret, 1001)).toBeNull();
  });
  it('rejects tampering, wrong app secrets, and expired states', () => {
    const state = createOnboardingState('admin', 'tenant', secret, 1000);
    expect(verifyOnboardingState(state.cookie+'extra', state.nonce, secret, 1001)).toBeNull();
    expect(verifyOnboardingState(state.cookie, state.nonce, 'other-app', 1001)).toBeNull();
    expect(verifyOnboardingState(state.cookie, state.nonce, secret, 601000)).toBeNull();
  });
});
