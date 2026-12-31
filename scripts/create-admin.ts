import bcrypt from 'bcryptjs';
import { neon, neonConfig } from '@neondatabase/serverless';
import { z } from 'zod';
import { loadEnvFile } from './load-env';
import { isLocalPostgres, localProxyEndpoint, databaseScriptMessage, withoutOverrides } from './local-target.mjs';
import { isGuestEmail } from '../lib/demo';

/** Read a password from the terminal without echoing it. Refuses non-interactive input. */
async function readHiddenPassword(prompt: string): Promise<string> {
  const stdin = process.stdin;
  const stdout = process.stdout;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Type the password on a terminal; it is not accepted as an argument');
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  let value = '';
  return await new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\n' || char === '\r' || char === '\u0004') return finish();
        if (char === '\u0003') return finish(new Error('cancelled'));
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  loadEnvFile();
  const email = z.string().trim().toLowerCase().max(254).pipe(z.email()).safeParse(process.argv[2]);
  const role = z.enum(['owner', 'editor', 'viewer']).optional().safeParse(process.argv[3]);
  if (!email.success || !role.success || process.argv.length > 4) {
    console.error('Usage: npm run create-admin -- <email> [owner|editor|viewer]');
    console.error('The password is typed next, hidden, and must be at least 14 characters.');
    return process.exit(1);
  }
  if (isGuestEmail(email.data)) {
    console.error('The demo guest account is created by npm run db:seed:demo and stays read-only.');
    return process.exit(1);
  }

  const password = await readHiddenPassword('Password: ');
  if (password.length < 14) {
    console.error('Password must be at least 14 characters.');
    return process.exit(1);
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  // Writes an account: only where the URL itself points, never where a query parameter sends it.
  withoutOverrides(databaseUrl, 'DATABASE_URL');

  const local = isLocalPostgres(databaseUrl);
  if (local && !process.env.NEON_LOCAL_PROXY) {
    throw new Error('Local Postgres needs NEON_LOCAL_PROXY. Start npm run db:proxy first.');
  }
  // The driver sends the connection string, password included, to this endpoint: only to this machine.
  if (process.env.NEON_LOCAL_PROXY) neonConfig.fetchEndpoint = localProxyEndpoint(process.env.NEON_LOCAL_PROXY);
  const sql = neon(databaseUrl);
  const passwordHash = await bcrypt.hash(password, 12);

  const [row] = await sql.query(
    `insert into app.admins (email, password_hash, role) values ($1, $2, coalesce($3::text, 'viewer'))
     on conflict (lower(btrim(email))) do update
     set password_hash = excluded.password_hash, role = coalesce($3::text, app.admins.role), is_active = true
     returning id, email, role`,
    [email.data, passwordHash, role.data ?? null],
  );

  console.log(`Admin ready, role: ${row.role}`);
}

main().catch((error) => {
  console.error(databaseScriptMessage(error, 'Admin setup failed'));
  process.exit(1);
});
