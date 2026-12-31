import type { DefaultSession } from 'next-auth';
import type {} from 'next-auth/jwt';

declare module 'next-auth' {
  interface User {
    /** Set by the credentials second step; carried into the session token. */
    mfa?: boolean;
  }

  interface Session {
    user: {
      id: string;
      role: import('@/lib/roles').Role;
    } & DefaultSession['user'];
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id?: string;
    /** The second factor was completed when this session started. */
    mfa?: boolean;
    role?: import('@/lib/roles').Role;
  }
}
