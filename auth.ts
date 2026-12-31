import NextAuth from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import Google from 'next-auth/providers/google';
import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { admins } from '@/db/schema';
import { normalizeRole } from '@/lib/roles';
import { loginIpRatelimit, loginEmailRatelimit } from '@/lib/ratelimit';
import { createChallenge, passwordFingerprint } from '@/lib/mfa/challenge';
import { MfaRequired } from '@/lib/mfa/errors';
import { clientIp } from '@/lib/mfa/limits';
import { authorizeSecondFactor } from '@/lib/mfa/login';
import { isMfaEnabled, passwordRequirement } from '@/lib/mfa/service';
import { boundToSeed, demoGuestEnabled, GUEST_EMAIL, isGuestEmail } from '@/lib/demo';
import { googleEnabled } from '@/lib/google-auth';

// Cost 12 matches passwords created by create-admin; never authenticate with this hash.
const DUMMY_PASSWORD_HASH = '$2b$12$ZgT305OzxkOZ3JyNOJ5PIu4mraBxXvv3kdx5Tdr5HtT2qxnSPa1P6';

export const { handlers, auth, signIn, signOut } = NextAuth({
  logger: { error: () => console.error('Authentication failed'), warn: () => console.warn('Authentication warning'), debug: () => {} },
  providers: [
    ...(googleEnabled() ? [Google] : []),
    Credentials({
      id: 'guest',
      name: 'Guest',
      credentials: {},
      authorize: async () => {
        if (!demoGuestEnabled()) return null;
        const [guest] = await db.select().from(admins)
          .where(sql`lower(btrim(${admins.email})) = ${GUEST_EMAIL}`).limit(1);
        // Only the seeded guest account: an imported one that holds the guest's email is not it.
        if (!guest?.isActive || guest.role !== 'viewer' || !boundToSeed('account', guest.email, guest.id)) return null;
        return { id: guest.id, email: guest.email };
      },
    }),
    Credentials({
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
        // Second step: the signed challenge from the first one and a code. No password is sent.
        mfaToken: { type: 'text' },
        mfaCode: { type: 'text' },
      },
      authorize: async (credentials, request) => {
        if (typeof credentials?.mfaToken === 'string') {
          return authorizeSecondFactor(credentials.mfaToken, credentials.mfaCode, clientIp(request.headers));
        }
        const email = credentials?.email;
        const password = credentials?.password;
        if (typeof email !== 'string' || typeof password !== 'string') return null;

        const normalizedEmail = email.trim().toLowerCase();
        // The guest account has no password. It can sign in only through the demo provider.
        if (isGuestEmail(normalizedEmail)) return null;
        const ip = clientIp(request.headers);
        // Local development can run without Redis. Every other environment fails closed.
        const skipLoginLimit = process.env.NODE_ENV === 'development' && !process.env.KV_REST_API_URL;
        if (!skipLoginLimit) try {
          // A blocked IP must not consume other accounts' budgets.
          const ipResult = await loginIpRatelimit.limit(ip);
          // Upstash returns success=true on timeout; login must fail closed.
          if (!ipResult.success || ipResult.reason === 'timeout') return null;
          const emailResult = await loginEmailRatelimit.limit(normalizedEmail);
          if (!emailResult.success || emailResult.reason === 'timeout') return null;
        } catch {
          return null;
        }

        const [admin] = await db.select().from(admins)
          .where(sql`lower(btrim(${admins.email})) = ${normalizedEmail}`).limit(1);
        const valid = await bcrypt.compare(password, admin?.passwordHash || DUMMY_PASSWORD_HASH);
        if (!admin?.isActive || !admin.passwordHash || !valid) return null;

        // A right password is not enough for an enrolled admin, and a database error here must not let it through.
        const requirement = await passwordRequirement(admin);
        if (requirement === 'blocked') {
          console.warn('[mfa] password sign-in refused: MFA_REQUIRED_FOR_OWNER is set and this owner has not enrolled');
          return null;
        }
        if (requirement === 'challenge') {
          throw new MfaRequired(createChallenge({ adminId: admin.id, passwordFingerprint: passwordFingerprint(admin.passwordHash) }));
        }
        return { id: admin.id, email: admin.email };
      },
    }),
  ],
  pages: { signIn: '/login', error: '/login' },
  session: { strategy: 'jwt' },
  callbacks: {
    async signIn({ user, account, profile }) {
      if (account?.provider !== 'google') return true;
      if (profile?.email_verified !== true || typeof profile.email !== 'string' || !profile.email.trim()) {
        return '/login?error=GoogleAccessDenied';
      }

      const [admin] = await db.select().from(admins)
        .where(sql`lower(btrim(${admins.email})) = ${profile.email.trim().toLowerCase()}`).limit(1);
      if (!admin?.isActive) return '/login?error=GoogleAccessDenied';
      // Google proves who they are, not that they gave the second factor: an enrolled admin
      // signs in with password and code only, so this door cannot open a full session without it.
      if (await isMfaEnabled(admin.id)) return '/login?error=GoogleMfaRequired';
      user.id = admin.id;
      user.email = admin.email;
      return true;
    },
    async jwt({ token, user }) {
      const id = user?.id ?? token.id;
      if (typeof id !== 'string' || !id) return null;
      // Set when a session starts: true only if the second step was completed (see authorizeSecondFactor).
      if (user) token.mfa = user.mfa === true;
      // Recheck access on every request so existing JWTs cannot retain revoked privileges.
      const [admin] = await db.select({ id: admins.id, email: admins.email, role: admins.role, isActive: admins.isActive })
        .from(admins).where(eq(admins.id, id)).limit(1);
      if (!admin?.isActive) return null;
      // A guest session is read-only even if the stored role was changed later.
      if (isGuestEmail(admin.email) && (!demoGuestEnabled() || admin.role !== 'viewer' || !boundToSeed('account', admin.email, admin.id))) return null;
      // An enrolled admin's session must carry the claim: this ends sessions that predate the
      // enrollment and any session another path might have opened. Tokens with the claim skip the lookup.
      if (token.mfa !== true && await isMfaEnabled(admin.id)) return null;
      token.id = admin.id;
      token.role = isGuestEmail(admin.email) ? 'viewer' : normalizeRole(admin.role);
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = normalizeRole(token.role);
      }
      return session;
    },
  },
});
