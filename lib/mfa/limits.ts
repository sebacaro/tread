// Attempt budgets for second-factor codes, at login and in the account settings. Fail closed:
// a Redis error or an Upstash timeout (which it reports as success) counts as "no".
import { mfaIpRatelimit, mfaUserRatelimit } from '@/lib/ratelimit';
export { clientIp } from '@/lib/client-ip';

async function allowed(limiter: { limit: (key: string) => Promise<{ success: boolean; reason?: string }> }, key: string) {
  try {
    const result = await limiter.limit(key);
    return result.success && result.reason !== 'timeout';
  } catch {
    return false;
  }
}

/** 10 attempts per address in 10 minutes. Asked first, so a blocked address spends nobody's account budget. */
export const allowMfaIp = (ip: string) => allowed(mfaIpRatelimit, ip);

/** 5 attempts per account in 15 minutes, successful or not. */
export const allowMfaUser = (adminId: string) => allowed(mfaUserRatelimit, adminId);
