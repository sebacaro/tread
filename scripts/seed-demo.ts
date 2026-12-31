// npm run db:seed:demo: fictional demo studies for a local database. See scripts/demo-data.ts.
import pg from 'pg';
import { seedDemo } from './demo-data';
import { loadEnvFile } from './load-env';
import { isLocalPostgres, databaseScriptMessage, withoutOverrides } from './local-target.mjs';

// The host node-postgres really connects to: `?host=` in the URL wins over its authority part.
function localDatabase(url: string) {
  // Even an allowed remote seed goes only where the URL itself says: no query string overrides.
  withoutOverrides(url, 'DATABASE_URL');
  if (!isLocalPostgres(url) && process.env.DEMO_SEED_ALLOW !== '1') {
    throw new Error('db:seed:demo only writes to a local database unless DEMO_SEED_ALLOW=1');
  }
  return url;
}

async function main() {
  loadEnvFile();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');

  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) throw new Error('Set NEXT_PUBLIC_APP_URL to the origin participants will visit before seeding');
  const prototype = new URL('/demo/kora', appUrl);
  if (!['https:', 'http:'].includes(prototype.protocol) || prototype.username || prototype.password) {
    throw new Error('NEXT_PUBLIC_APP_URL must be an HTTP(S) origin without credentials');
  }

  const client = new pg.Client({ connectionString: localDatabase(databaseUrl) });
  await client.connect();
  try {
    // DEMO_SEED_ADOPT=1: the owner confirms that unmarked demo rows were made by an older version of this seed.
    await seedDemo(client, prototype.href, { adopt: process.env.DEMO_SEED_ADOPT === '1' });
  } finally {
    await client.end();
  }

  console.log('Demo data ready. Links work only while DEMO_MODE and NEXT_PUBLIC_DEMO_MODE are both true.');
}

main().catch((error) => {
  console.error(databaseScriptMessage(error, 'Demo seed failed'));
  process.exit(1);
});
