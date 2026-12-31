// The retention route only runs when something calls it with CRON_SECRET: the deploy docs say so.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('vercel.json schedules the retention route daily and the docs explain CRON_SECRET', () => {
  const { crons } = JSON.parse(read('vercel.json'));
  assert.deepEqual(crons, [{ path: '/api/cron/replay-retention', schedule: '0 5 * * *' }]);
  assert.ok(existsSync(new URL('../app/api/cron/replay-retention/route.ts', import.meta.url)));
  assert.match(read('app/api/cron/replay-retention/route.ts'), /authorization'\) !== `Bearer \$\{secret\}`/);
  const deploy = read('README.md').split('## Deploy')[1].split('## Scripts')[0];
  for (const needed of ['CRON_SECRET', '/api/cron/replay-retention', 'Authorization: Bearer', 'vercel.json', 'at least once a day']) assert.ok(deploy.includes(needed), needed);
  assert.match(read('.env.example'), /Required in production[\s\S]*?CRON_SECRET=/);
});

test('the docs say analytics are deleted only with the exact opt-out of the dry run, and how much', () => {
  const deploy = read('README.md').split('## Deploy')[1].split('## Scripts')[0];
  const retention = read('lib/analytics-retention.ts');
  // The code: dry run unless exactly 'false', 30..3650 days, stopped projects, bounded batches.
  assert.match(retention, /ANALYTICS_RETENTION_DRY_RUN !== 'false'/);
  assert.match(retention, /days < 30 \|\| days > 3650/);
  assert.match(retention, /p\.status = 'stopped'/);
  assert.match(retention, /MAX_ANALYTICS_RETENTION_ROWS = 5000/);
  assert.match(retention, /MAX_ANALYTICS_RETENTION_ROWS \/ 2/);
  // The README says the same.
  for (const needed of ['`ANALYTICS_RETENTION_DRY_RUN` is exactly `false`', 'dry run that only counts', '30 to 3650', 'stopped projects', '2,500', 'mouse-grid cells']) {
    assert.ok(deploy.includes(needed), needed);
  }
  assert.doesNotMatch(deploy, /analytics older than `ANALYTICS_RETENTION_DAYS` when it is set/);
  const example = read('.env.example');
  assert.match(example, /exactly false[\s\S]*?ANALYTICS_RETENTION_DAYS=\nANALYTICS_RETENTION_DRY_RUN=\n/);
});

test('Vercel builds Tread as Next.js on a pinned Node major, and the docs cover the CLI path', () => {
  const config = JSON.parse(read('vercel.json'));
  // Without it, a project created by name gets the "Other" preset and every route answers 404.
  assert.equal(config.framework, 'nextjs');
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.engines.node, /^\d+\.x$/);
  assert.equal(JSON.parse(read('package-lock.json')).packages[''].engines.node, pkg.engines.node);
  const deploy = read('README.md').split('\n## Deploy\n')[1].split('\n## Scripts')[0];
  for (const needed of [
    'vercel integration add neon', '| vercel env add AUTH_SECRET production',
    'framework to `nextjs`', 'ignores the rest', '0032 included',
    'Correo o contraseña incorrectos.', 'NEXT_PUBLIC_APP_URL',
  ]) assert.ok(deploy.includes(needed), needed);
  // The message the README quotes is the one the login form shows.
  assert.ok(read('app/login/actions.ts').includes("'Correo o contraseña incorrectos.'"));
  // Secrets go through stdin, never as an argument.
  assert.doesNotMatch(deploy, /vercel env add [A-Z_]+ production [^\n]*\$\(/);
  assert.equal(read('README.md').includes(`Install Node.js ${pkg.engines.node.split('.')[0]}`), true);
});

test('nothing asks for Redis any more: rate limits live in Postgres', () => {
  // The Deploy button, the docs, the env template and the dependencies name no Redis service.
  const files = ['README.md', '.env.example', 'package.json', 'docs/owner-mfa.md', 'docs/replay-admission.md'];
  for (const file of files) assert.doesNotMatch(read(file), /upstash|\bredis\b|KV_REST_API/i, file);
  // drizzle-orm still lists Redis as an optional peer; nothing installs it.
  assert.deepEqual(Object.keys(JSON.parse(read('package-lock.json')).packages).filter((name) => /upstash|redis/i.test(name)), []);
  const button = read('README.md').match(/https:\/\/vercel\.com\/new\/clone\?[^)\s]+/g);
  assert.equal(button.length, 2);
  for (const url of button) assert.equal(new URL(url).searchParams.get('env'), 'DATABASE_URL,DATABASE_URL_UNPOOLED,AUTH_SECRET,CRON_SECRET');
  assert.ok(existsSync(new URL('../db/migrations/0032_rate_limits.sql', import.meta.url)));
  assert.match(read('app/api/cron/replay-retention/route.ts'), /purgeExpiredRateLimits/);
});
