// Login-only staging mode (TONK_LIVE_PHONE=dry). Validates the owner check against the existing Google
// sign-in and nothing else: no provider client, no ingress, no call state, no secrets, and it cannot arm.
// The Private phone dialog can show who is signed in; every action returns the same status.
import { createProxyOwnerVerifier } from './phone-owner.mjs';

export async function startOwnerCheck(env = process.env) {
  if (env.TONK_LIVE_PHONE !== 'dry') {
    if (env.TONK_LIVE_PHONE && env.TONK_LIVE_PHONE !== '0') console.warn('TONK_LIVE_PHONE is set to an unsupported value in this build; the phone surface stays off.');
    return null;
  }
  const email = env.TONK_PHONE_OWNER_EMAIL;
  if (typeof email !== 'string' || !email.trim() || email !== email.trim()) throw new Error('Live phone setting TONK_PHONE_OWNER_EMAIL is required');
  const verify = createProxyOwnerVerifier({ endpoint: env.TONK_PHONE_AUTH_URL || undefined, ownerEmail: email });
  const bridge = {
    async control(cookie) {
      if (!(await verify(cookie))) throw new Error('Phone unavailable');
      // Any action gets the same answer. Nothing is armed and no code is issued.
      return { paired: false, callOnly: true, history: [{ kind: 'Owner check', text: 'Signed in as the owner through Google', reply: 'Dry run: calling is not enabled, no provider access' }] };
    },
  };
  return { bridge, ingress: null, close: async () => {} };
}
