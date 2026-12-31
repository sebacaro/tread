import { sessionPossession, credentialDigest } from '@/lib/replay-invitations';
import { BodyTooLarge, readBoundedBytes } from '@/lib/bounded-body';
import { NextResponse } from 'next/server';
import { getPublicProject } from '@/lib/public-project';
import { insertEvents } from '@/lib/sessions';
import { ingestRatelimit, catalogRatelimit, ingestProjectRatelimit } from '@/lib/ratelimit';
import { upsertMousemoveGrid } from '@/lib/mousemove';
import { MAX_CATALOG_IDS, screenCatalogSchema } from '@/lib/screen-catalog';
import { isDemoProject } from '@/lib/demo';
import { appendCatalogs, type CatalogChanges } from '@/lib/projects';
import { ingestBodySchema } from '@/lib/ingest-schema';
import { reserveIngestBudget } from '@/lib/ingest-budget';
import { refuseGuest } from '@/lib/guest-request';

async function post(request: Request) {
  const access = await getPublicProject(request, 'ingest');
  if (access.response) return access.response;
  const { project, ip } = access;
  const { success, reset } = await ingestRatelimit.limit(`${project.id}:ingest:${ip}`);
  if (!success) {
    return NextResponse.json(
      { error: 'rate limited' },
      { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) } },
    );
  }

  if (project.status === 'stopped') {
    return NextResponse.json({ error: 'project is not active' }, { status: 403 });
  }

  const projectLimit = await ingestProjectRatelimit.limit(project.id);
  if (!projectLimit.success) return NextResponse.json({ error: 'rate limited' }, { status: 429, headers: { 'Retry-After': '60' } });

  // Bound streamed bodies too: Content-Length is optional and untrusted.
  let bytes: Buffer;
  try {
    bytes = await readBoundedBytes(request, 256_000);
  } catch (error) {
    if (error instanceof BodyTooLarge) return NextResponse.json({ error: 'payload too large' }, { status: 413 });
    return NextResponse.json({ error: 'unreadable body' }, { status: 400 });
  }
  let body;
  try { body = JSON.parse(bytes.toString('utf8')); } catch { body = null; }
  if (body?.type === 'screen_catalog') {
    const parsed = screenCatalogSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'invalid screen catalog' }, { status: 400 });
    // The token is public, so what it sends may add to the catalogs but never replaces them: an
    // id once recorded stays, and nothing changes once a catalog holds the most it may. The
    // seeded demo keeps the catalogs the seed wrote; no visitor changes them.
    if (isDemoProject(project.id)) return new Response(null, { status: 202 });
    const changes: CatalogChanges = {};
    for (const [field, incoming] of [
      ['screenCatalog', parsed.data.screens],
      ['hotspotCatalog', parsed.data.hotspots],
    ] as const) {
      const saved = project[field] ?? [];
      const merged = [...new Set([...saved, ...(incoming ?? [])])];
      // A first look at the list this request read, to skip writes and rate limits that add nothing;
      // appendCatalogs merges with the stored list in the database itself.
      if (merged.length > saved.length && merged.length <= MAX_CATALOG_IDS) changes[field] = merged.slice(saved.length);
    }
    if (!Object.keys(changes).length) return new Response(null, { status: 202 });
    const limited = await catalogRatelimit.limit(project.id);
    if (!limited.success) return NextResponse.json({ error: 'rate limited' }, { status: 429, headers: { 'Retry-After': '60' } });
    // Authoring metadata never enters analytics or creates a participant session.
    await appendCatalogs(project.id, changes, MAX_CATALOG_IDS);
    return new Response(null, { status: 202 });
  }
  if (project.status !== 'active') {
    return NextResponse.json({ error: 'project is not active' }, { status: 403 });
  }
  const parsed = ingestBodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'invalid events' }, { status: 400 });
  const { sessionId, events: incomingEvents } = parsed.data;
  if (!await sessionPossession(request, project.id, sessionId)) return NextResponse.json({ error: 'session_credential_invalid' }, { status: 409 });
  const auth = { digest: credentialDigest(request.headers.get('x-session-credential')) };
  const analyticsEvents = incomingEvents.filter(event => event.type !== 'replay_error');
  const diagnosticEvents = incomingEvents.filter(event => event.type === 'replay_error');
  if (analyticsEvents.length && !await reserveIngestBudget(project.id, sessionId, analyticsEvents.length,
    diagnosticEvents.length ? Buffer.byteLength(JSON.stringify(analyticsEvents)) : bytes.length, { count: 0, bytes: 0 }, auth)) {
    return NextResponse.json({ error: 'session unavailable or quota exceeded' }, { status: 429, headers: { 'Retry-After': '60' } });
  }
  // Exhausted replay diagnostics must never discard clicks in the same flush.
  const diagnosticBytes = Buffer.byteLength(JSON.stringify(diagnosticEvents));
  const diagnosticsAllowed = diagnosticEvents.length && await reserveIngestBudget(project.id, sessionId,
    diagnosticEvents.length, diagnosticBytes, { count: diagnosticEvents.length, bytes: diagnosticBytes }, auth);
  const acceptedEvents = diagnosticsAllowed ? incomingEvents : analyticsEvents;
  const events = acceptedEvents.filter(event => event.type !== 'mousemove');
  const cells = acceptedEvents.filter(event => event.type === 'mousemove');
  if (events.length > 0) await insertEvents(project.id, sessionId, events, auth);
  if (cells.length > 0) await upsertMousemoveGrid(project.id, sessionId, cells, auth);
  return new Response(null, { status: 202 });
}

// A token and its matching public id authorize only this binary availability check.
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  const projectId = new URL(request.url).searchParams.get('projectId') || '';
  const access = await getPublicProject(request, 'status');
  if (access.response) return NextResponse.json({ status: 'unavailable' }, { status: access.response.status, headers });
  const { project, ip } = access;
  const limited = await ingestRatelimit.limit(`${project.id}:status:${ip}`);
  if (!limited.success) return NextResponse.json({ status: 'unavailable' }, { status: 429, headers });
  return NextResponse.json({ status: project.id === projectId && project.status === 'active' ? 'active' : 'unavailable' }, { headers });
}


export async function POST(request: Request) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  try { return await post(request); }
  catch (error) {
    if (error instanceof Error && error.message === 'session_credential_invalid') return NextResponse.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
