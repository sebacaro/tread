// Local app only. Creates isTest sessions in a disposable local database or the explicitly allowed Neon branch.
// node scripts/load-survey.mjs http://127.0.0.1:3000 <shareSlug> [participants=500]
// DATABASE_URL is required. A pooled Neon branch is allowed only when its endpoint id
// exactly matches LOAD_TEST_ALLOW_NEON_ENDPOINT.
// Optional LOAD_TEST_PG_URL monitors the same database (never a direct Neon connection).
// Before any participant, the script proves the running app reads DATABASE_URL: it writes a
// probe study there and requires the app to serve it. An app on any other database is refused.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { effectiveTarget, isLocalPostgres } from './local-target.mjs';

export function localTarget(input) {
  const url = new URL(input);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)) throw new Error('Only a local test server is allowed');
  return url.origin;
}
export function testDatabase(input, allowedEndpoint) {
  const url = new URL(input);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Expected PostgreSQL database');
  // What node-postgres really connects to: query parameters can name another host or database.
  const target = effectiveTarget(input);
  const local = isLocalPostgres(input) && /^capacity_test_[a-z0-9_]+$/.test(target.database);
  const branch = typeof allowedEndpoint === 'string'
    && /^ep-[a-z0-9-]+$/.test(allowedEndpoint)
    && url.hostname.split('.')[0] === `${allowedEndpoint}-pooler`
    && url.hostname.endsWith('.neon.tech') && url.searchParams.get('sslmode') === 'require'
    && [...url.searchParams.keys()].every((key) => ['sslmode', 'channel_binding'].includes(key));
  if (!local && !branch) throw new Error('Only disposable local databases or the explicitly allowed pooled Neon branch are allowed');
  return url;
}
export function percentile(values, p = 0.95) {
  return values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] : null;
}

/**
 * The checks above say what the script connects to, not what the app does: its own
 * DATABASE_URL may be another, real database. A probe study with a random slug and title is
 * written through `client` (the checked database) and the app must serve that very title.
 * The probe is deleted whatever happens.
 */
export async function proveAppDatabase(base, client) {
  const slug = randomBytes(12).toString('hex');
  const title = `Load test probe ${randomBytes(8).toString('hex')}`;
  const { rows: [probe] } = await client.query(
    "insert into app.research_studies(title, status, share_slug, version) values ($1, 'live', $2, 1) returning id", [title, slug]);
  try {
    await client.query('insert into app.research_study_versions(study_id, version, snapshot) values ($1, 1, $2)', [probe.id, JSON.stringify({ title, blocks: [] })]);
    let served;
    try {
      const response = await fetch(`${base}/api/research/public/studies/${slug}`, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      served = response.ok ? (await response.json())?.study?.title : undefined;
    } catch { served = undefined; }
    if (served !== title) throw new Error('The app does not read DATABASE_URL; refusing to load it');
  } finally {
    await client.query('delete from app.research_studies where id = $1', [probe.id]);
  }
}

export async function loadSurvey(base, slug, count = 500, monitorUrl, { client: probeClient } = {}) {
  base = localTarget(base);
  const database = testDatabase(process.env.DATABASE_URL, process.env.LOAD_TEST_ALLOW_NEON_ENDPOINT);
  if (!/^[a-f0-9]{24}$/.test(slug) || !Number.isInteger(count) || count < 1 || count > 500) throw new Error('Expected a study slug and 1–500 participants');
  if (monitorUrl && testDatabase(monitorUrl, process.env.LOAD_TEST_ALLOW_NEON_ENDPOINT).href !== database.href) {
    throw new Error('Monitor must use the app database URL');
  }
  const client = probeClient ?? new pg.Client({ connectionString: database.href, connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
  if (!probeClient) await client.connect();
  try { await proveAppDatabase(base, client); } finally { if (!probeClient) await client.end(); }
  let monitor;
  let peakConnections = null;
  let peakActive = null;
  let monitorFailed = false;
  if (monitorUrl) {
    monitor = new pg.Client({ connectionString: monitorUrl, connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
    await monitor.connect();
  }
  const latencies = [], participantTimes = [], errors = {}, httpStatuses = {};
  let participantErrors = 0;
  let requests = 0, completed = 0, running = true;
  const poll = (async () => {
    while (monitor && running) {
      const { rows: [row] } = await monitor.query("select count(*)::int total, count(*) filter (where state='active')::int active from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()");
      peakConnections = Math.max(peakConnections ?? 0, row.total);
      peakActive = Math.max(peakActive ?? 0, row.active);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  })().catch(() => { monitorFailed = true; });
  async function call(path, body, token) {
    const start = performance.now();
    requests++;
    try {
      const response = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', ...(token ? { 'x-session-token': token } : {}) },
        redirect: 'error', ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
      httpStatuses[response.status] = (httpStatuses[response.status] ?? 0) + 1;
      if (!response.ok) throw new Error(String(response.status));
      return await response.json();
    } catch (error) {
      const key = /^\d{3}$/.test(error.message) ? error.message : 'network_or_timeout';
      errors[key] = (errors[key] ?? 0) + 1;
      throw error;
    } finally { latencies.push(performance.now() - start); }
  }
  const start = performance.now();
  try {
    // Validate the fixture before creating any participants.
    const live = await call(`/api/research/public/studies/${slug}`);
    const blocks = live.study.blocks.filter((block) => !['welcome', 'thank_you'].includes(block.type));
    if (blocks.some((block) => !['context', 'yes_no', 'open_question', 'simple_input', 'opinion_scale', 'multiple_choice', 'legal'].includes(block.type))) throw new Error('Use a simple survey fixture without tasks or routing');
    await Promise.all(Array.from({ length: count }, async () => {
      const participantStart = performance.now();
      try {
        const session = await call(`/api/research/public/studies/${slug}/sessions`, { consent: true, isTest: true, viewportW: 1280, viewportH: 800 });
        let next = blocks[0]?.id;
        for (let step = 0; next && step < 50; step++) {
          const block = blocks.find((item) => item.id === next);
          if (!block) throw new Error('Unexpected block in fixture');
          const value = block.type === 'yes_no' ? { answer: true } : block.type === 'legal' ? { accepted: true }
            : block.type === 'opinion_scale' ? { value: block.config.min ?? 1 }
              : block.type === 'multiple_choice' ? { choices: [block.config.options[0].id] }
                : block.type === 'context' ? { confirmed: true } : { text: block.config.inputType === 'number' ? '3' : 'capacity test' };
          const progress = await call(`/api/research/public/sessions/${session.sessionId}/responses`, { blockId: block.id, status: 'completed', value, durationMs: 1000 }, session.token);
          next = progress.next;
        }
        if (next) throw new Error('Fixture exceeds 50 blocks');
        await call(`/api/research/public/sessions/${session.sessionId}/finish`, {}, session.token);
        completed++;
      } catch { participantErrors++; }
      finally { participantTimes.push(performance.now() - participantStart); }
    }));
  } finally {
    running = false;
    await poll;
    await monitor?.end();
  }
  return { participants: count, completed, participantErrors, requests, httpStatuses, errors, errorRate: Object.values(errors).reduce((a, b) => a + b, 0) / requests,
    requestP50Ms: percentile(latencies, 0.50), requestP95Ms: percentile(latencies), requestP99Ms: percentile(latencies, 0.99),
    participantP50Ms: percentile(participantTimes, 0.50), participantP95Ms: percentile(participantTimes), participantP99Ms: percentile(participantTimes, 0.99), elapsedMs: performance.now() - start,
    peakConnections, peakActive, monitorFailed, connectionMeasurement: monitor ? 'pg_stat_activity on target database, 100ms sampling plus query RTT, excludes monitor' : 'not measured' };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadSurvey(process.argv[2], process.argv[3], Number(process.argv[4] ?? 500), process.env.LOAD_TEST_PG_URL)
    .then((result) => { console.log(result); if (result.completed !== result.participants) process.exitCode = 1; })
    .catch(() => { console.error('Load test failed; check local URL, disposable fixture and database.'); process.exitCode = 1; });
}
