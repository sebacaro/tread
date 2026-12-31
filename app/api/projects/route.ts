import { NextResponse } from 'next/server';
import { prototypeUrl as checkedPrototypeUrl, PROTOTYPE_URL_ERROR } from '@/lib/prototype-url';
import { apiAccess } from '@/lib/access';
import { projectScope } from '@/lib/demo';
import { createProject, listProjectsWithOwner } from '@/lib/projects';
import { buildSnippet } from '@/lib/snippet';
import { saveScreenshot, screenshotStorageReady, StorageError, storageErrorResponse, MAX_SCREENSHOT_BYTES } from '@/lib/storage';
import { BodyTooLarge, FORM_OVERHEAD_BYTES, readBoundedForm } from '@/lib/bounded-body';

export async function GET() {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;

  const list = await listProjectsWithOwner(projectScope(access), { seeded: !!access.guest });
  return NextResponse.json({ projects: list });
}

export async function POST(request: Request) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  // At most the screenshot limit plus the form's own bytes is ever read.
  let form: FormData | null;
  try {
    form = await readBoundedForm(request, MAX_SCREENSHOT_BYTES + FORM_OVERHEAD_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLarge) return storageErrorResponse(new StorageError('screenshot_too_large', 413))!;
    throw error;
  }
  if (!form) return NextResponse.json({ error: 'name is required' }, { status: 400 });
  const name = form.get('name');
  const studyType = form.get('study_type');
  const screenshot = form.get('screenshot');
  const prototypeUrlField = form.get('prototype_url');

  if (typeof name !== 'string' || !name.trim()) {
    return NextResponse.json({ error: 'name is required' }, { status: 400 });
  }
  if (studyType !== 'task' && studyType !== 'first_click') {
    return NextResponse.json({ error: 'study_type must be "task" or "first_click"' }, { status: 400 });
  }

  let prototypeUrl: string | null = null;
  if (typeof prototypeUrlField === 'string' && prototypeUrlField.trim()) {
    prototypeUrl = checkedPrototypeUrl(prototypeUrlField);
    if (!prototypeUrl) return NextResponse.json({ error: PROTOTYPE_URL_ERROR, code: 'invalid_prototype_url' }, { status: 400 });
  }

  let screenshotUrl: string | null = null;
  if (screenshot instanceof File && screenshot.size > 0) {
    if (!screenshotStorageReady()) {
      return NextResponse.json(
        { error: 'No screenshot storage is configured. Create the study without a screenshot, or set BLOB_READ_WRITE_TOKEN or the object storage variables first.' },
        { status: 503 },
      );
    }
    try {
      screenshotUrl = await saveScreenshot(screenshot);
    } catch (error) {
      // Rejections (size, type, full) say why; an outage gets the general message.
      if (error instanceof StorageError && error.status !== 503) return storageErrorResponse(error)!;
      return NextResponse.json({ error: 'El almacenamiento de capturas está temporalmente no disponible. Crea el estudio sin captura y agrégala cuando se restablezca el servicio.' }, { status: 503 });
    }
  }

  const project = await createProject({
    name: name.trim(),
    studyType,
    screenshotUrl,
    prototypeUrl,
    createdBy: access.id,
  });

  return NextResponse.json({ project, ...buildSnippet(project) }, { status: 201 });
}
