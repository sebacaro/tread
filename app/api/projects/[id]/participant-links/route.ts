import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { getProjectById } from '@/lib/projects';
import { buildSnippet } from '@/lib/snippet';
import { invitationKeyVersion, invitationMode, signInvitation } from '@/lib/invitation-token';
import { manageInvitation, invitationDiagnostics } from '@/lib/replay-invitations';
import { readJson } from '@/lib/read-json';
import { z } from 'zod';
import { invitationUserRatelimit, invitationProjectRatelimit } from '@/lib/ratelimit';

const campaignAction = z.object({ action: z.enum(['copy', 'renew', 'revoke']) }).strict();

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;
  if (request.headers.get('origin') !== new URL(request.url).origin) return NextResponse.json({ error: 'invalid_origin' }, { status: 403 });
  const { id } = await params;
  let body;
  try { body = campaignAction.safeParse(await readJson(request, 1024)); }
  catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  if (!body.success) return NextResponse.json({ error: 'invalid_action' }, { status: 400 });
  const { action } = body.data;
  // A plain copy, with invitations off, is the same read as GET: no campaign, no signing, so
  // no invitation budget and no Redis.
  if (action === 'copy' && invitationMode() === 'off') {
    const project = await getProjectById(id);
    if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });
    return NextResponse.json({ url: `${buildSnippet(project).url}&ref=participante`, campaign: null, reasons: [] }, { headers: { 'Cache-Control': 'no-store' } });
  }
  // Same rule as the other limits: local development without Redis skips them.
  if (process.env.KV_REST_API_URL || process.env.NODE_ENV !== 'development') {
    const userLimit = await invitationUserRatelimit.limit(access.id);
    const projectLimit = userLimit.success && userLimit.reason !== 'timeout' ? await invitationProjectRatelimit.limit(id) : null;
    if (!userLimit.success || userLimit.reason === 'timeout' || !projectLimit?.success || projectLimit.reason === 'timeout') return NextResponse.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil(((projectLimit ?? userLimit).reset - Date.now()) / 1000))) } });
  }
  const project = await getProjectById(id);
  if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });
  try {
    // Check signing configuration before committing a new campaign.
    if (action !== 'revoke') await signInvitation({ id, projectId: id, keyVersion: invitationKeyVersion(), createdAt: new Date(), expiresAt: new Date(Date.now() + 1000) });
    const campaign = await manageInvitation(id, access.id, invitationKeyVersion(), action);
    const url = campaign ? `${buildSnippet(project).url}&ref=participante&invite=${encodeURIComponent(await signInvitation(campaign))}` : null;
    return NextResponse.json({ url, campaign, reasons: await invitationDiagnostics(id) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return NextResponse.json({ error: 'invitation_unavailable' }, { status: 503 }); }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  const label = new URL(request.url).searchParams.get('label');
  if (label === null) return NextResponse.json({ error: 'label is required' }, { status: 400 });

  const { id } = await params;
  const project = await getProjectById(id);
  if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });

  return NextResponse.json({ url: `${buildSnippet(project).url}&ref=${encodeURIComponent(label)}` });
}
