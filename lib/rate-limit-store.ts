import { createHmac, hkdfSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { authSecret } from '@/lib/auth-secret';
import { db } from '@/lib/db';

// Sliding-window rate limits kept in Postgres (app.rate_limit_hit, migration 0032).

type Unit = 's' | 'm' | 'h';
export type Duration = `${number} ${Unit}`;
export type Limiter = { tokens: number; window: Duration };
export type RatelimitConfig = { limiter: Limiter; prefix: string; timeout?: number };
export type RatelimitResult = { success: boolean; limit: number; remaining: number; reset: number; reason?: 'timeout' };

const UNIT_MS: Record<Unit, number> = { s: 1000, m: 60_000, h: 3_600_000 };

export function durationMs(window: Duration): number {
  const match = /^(\d+) ([smh])$/.exec(window);
  if (!match) throw new Error(`Invalid rate limit window: ${window}`);
  return Number(match[1]) * UNIT_MS[match[2] as Unit];
}

const subkeys = new Map<string, Buffer>();
// A key of its own, derived from the Auth.js secret with a label, as for MFA challenges.
function bucketKey(secret: string): Buffer {
  let key = subkeys.get(secret);
  if (!key) {
    key = Buffer.from(hkdfSync('sha256', secret, 'tread-rate-limit', 'v1', 32));
    subkeys.clear();
    subkeys.set(secret, key);
  }
  return key;
}

/**
 * The stored key: an HMAC of the limiter's prefix and the identifier. Identifiers are addresses,
 * emails and ids; keyed by a server secret, a stored digest cannot be reversed by trying every
 * IPv4 address or a list of emails.
 */
export function rateLimitBucket(prefix: string, identifier: string, secret = authSecret()): string {
  if (!secret) throw new Error('AUTH_SECRET is not set');
  // JSON keeps the pair unambiguous: no prefix and identifier can be split another way.
  return createHmac('sha256', bucketKey(secret)).update(JSON.stringify([prefix, identifier])).digest('hex');
}

const timedOut = (limit: number): RatelimitResult => ({ success: false, limit, remaining: 0, reset: Date.now() + 60_000, reason: 'timeout' });

export class SlidingWindowRatelimit {
  static slidingWindow(tokens: number, window: Duration): Limiter {
    return { tokens, window };
  }

  readonly config: RatelimitConfig;
  private readonly windowMs: number;

  constructor(config: RatelimitConfig) {
    if (!Number.isInteger(config.limiter.tokens) || config.limiter.tokens < 1) throw new Error('Invalid rate limit');
    this.config = config;
    this.windowMs = durationMs(config.limiter.window);
  }

  /** Counts one request for the identifier. Past the timeout the answer is a refusal marked 'timeout'. */
  async limit(identifier: string): Promise<RatelimitResult> {
    const { tokens } = this.config.limiter;
    const bucket = rateLimitBucket(this.config.prefix, identifier);
    const query = db.execute(sql`
      select allowed, remaining, reset_ms
      from app.rate_limit_hit(decode(${bucket}, 'hex'), ${tokens}::integer, ${this.windowMs}::bigint)
    `);
    // A late answer or failure after the timeout must not surface as an unhandled rejection.
    query.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), this.config.timeout ?? 3000); });
    try {
      const result = await Promise.race([query, deadline]);
      if (!result) return timedOut(tokens);
      const row = result.rows[0] as { allowed?: unknown; remaining?: unknown; reset_ms?: unknown } | undefined;
      if (!row || typeof row.allowed !== 'boolean') throw new Error('Invalid rate limit answer');
      return { success: row.allowed, limit: tokens, remaining: Number(row.remaining), reset: Number(row.reset_ms) };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Deletes rate limit rows whose windows are over, batch after batch until none is left or the time
 * budget runs out. Run by the daily cron; app.rate_limit_hit also removes a few on every new row.
 */
export async function purgeExpiredRateLimits({ batch = 5000, budgetMs = 60_000 } = {}) {
  const started = Date.now();
  let deleted = 0;
  while (Date.now() - started < budgetMs) {
    const result = await db.execute(sql`
      with gone as (
        delete from app.rate_limit_hits h
        using (
          select bucket, window_index from app.rate_limit_hits
          where expires_at < now()
          order by expires_at
          limit ${batch}
          for update skip locked
        ) doomed
        where h.bucket = doomed.bucket and h.window_index = doomed.window_index
        returning 1
      )
      select count(*)::integer as n from gone
    `);
    const n = Number((result.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
    deleted += n;
    if (n < batch) return { deleted, remaining: false };
  }
  return { deleted, remaining: true };
}
