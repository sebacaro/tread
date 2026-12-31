import { Ratelimit as UpstashRatelimit } from '@upstash/ratelimit';

export class Ratelimit extends UpstashRatelimit {
  constructor(config: ConstructorParameters<typeof UpstashRatelimit>[0]) {
    super({ timeout: 1000, ...config });
    const remote = this.limit.bind(this);
    this.limit = async (identifier, options) => {
      try {
        const result = await remote(identifier, options);
        if (result.reason !== 'timeout') return result;
      } catch {
        // No confirmed budget from Redis.
      }
      return { success: false, limit: 0, remaining: 0, reset: Date.now() + 60000,
        reason: 'timeout', pending: Promise.resolve() };
    };
  }
}
