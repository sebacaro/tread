import { SlidingWindowRatelimit, type RatelimitConfig, type RatelimitResult } from '@/lib/rate-limit-store';

// Fail closed: a database error, a timeout or any answer that is not a confirmed budget is a refusal.
export class Ratelimit extends SlidingWindowRatelimit {
  constructor(config: RatelimitConfig) {
    super({ timeout: 3000, ...config });
    const counted = this.limit.bind(this);
    this.limit = async (identifier: string): Promise<RatelimitResult> => {
      try {
        const result = await counted(identifier);
        if (result.reason !== 'timeout') return result;
      } catch {
        // No confirmed budget.
      }
      return { success: false, limit: 0, remaining: 0, reset: Date.now() + 60000, reason: 'timeout' };
    };
  }
}
