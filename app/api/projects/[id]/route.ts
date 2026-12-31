import { readJsonBody } from '@/lib/read-json';
import { demoProject } from '@/lib/demo';
import { NextResponse } from 'next/server';
import { prototypeUrl as checkedPrototypeUrl, PROTOTYPE_URL_ERROR } from '@/lib/prototype-url';
import { isSessionId } from '@/lib/sessions';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { canEdit } from '@/lib/roles';
import { deleteProject, getProjectById, seededProjectTotals, replayConfigSchema, updateProjectReplay, updateProjectPrototypeUrl, updateProjectStatus, type ProjectStatus } from '@/lib/projects';
import { buildSnippet } from '@/lib/snippet';
import { storageErrorResponse } from '@/lib/storage';

const VALID_STATUSES: ProjectStatus[] = ['draft', 'active', 'stopped'];

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;

  const { id } = await params;
  if (!isSessionId(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const hidden = projectOutOfScope(access, id);
  if (hidden) return hidden;
  const project = await getProjectById(id);
  if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (canEdit(access.role)) return NextResponse.json({ project, ...buildSnippet(project) });
  // The ingest token, and the snippet and link that carry it, let their holder send data.
  const { ingestToken: _ingestToken, ...safe } = project;
  // The guest's totals count only the sessions the demo seed made.
  return NextResponse.json({ project: access.guest ? { ...demoProject, createdAt: project.createdAt, ...await seededProjectTotals(id) } : safe });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  const { id } = await params;
  if (!isSessionId(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (body && typeof body === 'object' && Object.keys(body).some((key) => key.startsWith('replay'))) {
    const parsed = replayConfigSchema.strict().safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'invalid_replay_config' }, { status: 400 });
    try {
      const project = await updateProjectReplay(id, parsed.data);
      if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });
      return NextResponse.json({ project });
    } catch (error) {
      if (error instanceof Error && error.message === 'replay_config_changed') {
        return NextResponse.json({ error: error.message }, { status: 409 });
      }
      if (error instanceof Error && error.message === 'replay_masking_cannot_be_weakened') {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
  }

  if (body?.prototypeUrl !== undefined) {
    if (typeof body.prototypeUrl !== 'string' || !body.prototypeUrl.trim()) {
      return NextResponse.json({ error: 'prototypeUrl must be a non-empty string' }, { status: 400 });
    }
    const prototypeUrl = checkedPrototypeUrl(body.prototypeUrl);
    if (!prototypeUrl) return NextResponse.json({ error: PROTOTYPE_URL_ERROR, code: 'invalid_prototype_url' }, { status: 400 });
    const project = await updateProjectPrototypeUrl(id, prototypeUrl);
    if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });
    return NextResponse.json({ project });
  }

  const status = body?.status;
  if (!VALID_STATUSES.includes(status)) {
    return NextResponse.json({ error: `status must be one of ${VALID_STATUSES.join(', ')}` }, { status: 400 });
  }

  const project = await updateProjectStatus(id, status);
  if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });

  return NextResponse.json({ project });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  const { id } = await params;
  try {
    const project = await deleteProject(id);
    if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });
    return NextResponse.json({ project });
  } catch (error) {
    const response = storageErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
