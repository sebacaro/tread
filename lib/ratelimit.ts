import { Ratelimit } from '@/lib/public-ratelimit';
import { Redis } from '@upstash/redis';

// The Vercel Marketplace "Upstash for Redis" integration provisions
// KV_REST_API_URL/KV_REST_API_TOKEN (legacy @vercel/kv names), not the
// UPSTASH_REDIS_* names Redis.fromEnv() expects — wire it up explicitly.
function redisClient() {
  try {
    return new Redis({ url: process.env.KV_REST_API_URL!, token: process.env.KV_REST_API_TOKEN! });
  } catch {
    throw new Error('Invalid Redis configuration');
  }
}
const redis = redisClient();

export const invalidTokenRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(20, '1 m'), prefix: 'ratelimit:invalid-token',
});

export const ingestRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:ingest',
});

export const catalogRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(10, '1 m'),
  prefix: 'ratelimit:screen-catalog',
});

// Session create/finish are one-shot per visitor, but still gated: a leaked
// project token (it's embedded in the public snippet) must not let someone
// spam fake sessions into the database without limit.
export const sessionsRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:sessions',
});

export const replayRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:replay',
});

// Aggregate uploads across IPs before reading or decompressing the body.
export const replayProjectRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(300, '1 m'), prefix: 'ratelimit:replay-project',
});

export const researchRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:research',
});

// Progress of prototype tasks is sent while the person clicks, apart from their answers.
export const researchTaskRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:research-task',
});

// Images have their own window, so loading them never eats the budget for answers.
export const researchImageRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:research-image',
});

// Read API with a token (MCP): per address before looking the token up, and per token after.
export const researchApiRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:research-api',
});

// Public reports: every visit reads a whole study.
export const researchReportRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '1 m'),
  prefix: 'ratelimit:research-report',
});

// Shared study budget bounds a distributed burst before SQL writes.
export const researchStudyRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(3000, '1 m'), prefix: 'ratelimit:research-study',
});

// Aggregate budget across IPs sharing the public project token.
export const ingestProjectRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(3000, '1 m'), prefix: 'ratelimit:ingest-project',
});

// Credential checks share budgets across both the form and NextAuth callback.
export const loginIpRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(10, '10 m'), prefix: 'ratelimit:login-ip', timeout: 3000,
});

export const loginEmailRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(5, '15 m'), prefix: 'ratelimit:login-email', timeout: 3000,
});

// New recordings have separate budgets; ongoing uploads and clicks do not spend them.
export const replayAdmissionRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(5, '1 m'), prefix: 'ratelimit:replay-admission',
});
export const replayAdmissionProjectRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(20, '1 m'), prefix: 'ratelimit:replay-admission-project',
});

export const invitationUserRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(20, '1 m'), prefix: 'ratelimit:invitation-user',
});
export const invitationProjectRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(30, '1 m'), prefix: 'ratelimit:invitation-project',
});

// Second-factor attempts have budgets of their own, apart from the password ones. The user budget
// is keyed by admin id and only reachable with a valid challenge or session, so guessing codes
// from outside cannot lock a victim out. Same fail-closed handling as the login limiters.
export const mfaIpRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(10, '10 m'), prefix: 'ratelimit:mfa-ip', timeout: 3000,
});

export const mfaUserRatelimit = new Ratelimit({
  redis, limiter: Ratelimit.slidingWindow(5, '15 m'), prefix: 'ratelimit:mfa-user', timeout: 3000,
});
