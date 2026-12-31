import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { getProjectById, updateProjectScreenshot, upsertScreenScreenshot } from '@/lib/projects';
import { BodyTooLarge, FORM_OVERHEAD_BYTES, readBoundedForm } from '@/lib/bounded-body';
import { MAX_SCREENSHOT_BYTES, saveScreenshot, screenshotStorageReady, StorageError, storageErrorResponse } from '@/lib/storage';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  const { id } = await params;
  const existing = await getProjectById(id);
  if (!existing) return NextResponse.json({ error: 'not found' }, { status: 404 });

  // At most the screenshot limit plus the form's own bytes is ever read, with or without Content-Length.
  let form: FormData | null;
  try {
    form = await readBoundedForm(request, MAX_SCREENSHOT_BYTES + FORM_OVERHEAD_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLarge) return storageErrorResponse(new StorageError('screenshot_too_large', 413))!;
    form = null;
  }
  const screenshot = form?.get('screenshot');
  const screenField = form?.get('screen');
  if (!(screenshot instanceof File) || screenshot.size === 0) {
    return NextResponse.json({ error: 'screenshot file is required' }, { status: 400 });
  }
  if (!screenshotStorageReady()) {
    return NextResponse.json(
      { error: 'No screenshot storage is configured. Set BLOB_READ_WRITE_TOKEN or the object storage variables first.' },
      { status: 503 },
    );
  }

  let url: string;
  try {
    url = await saveScreenshot(screenshot);
  } catch (error) {
    // Rejections (size, type, full) say why; an outage gets the general message.
    if (error instanceof StorageError && error.status !== 503) return storageErrorResponse(error)!;
    return NextResponse.json({ error: 'El almacenamiento de capturas está temporalmente no disponible. La captura anterior se conserva; inténtalo cuando se restablezca el servicio.' }, { status: 503 });
  }

  if (typeof screenField === 'string' && screenField.trim().length > 0) {
    const screen = screenField.trim();
    await upsertScreenScreenshot(id, screen, url);
    // Keep the legacy single screenshot as a fallback only if the project never had one.
    const project = await updateProjectScreenshot(id, url, { onlyIfEmpty: true });
    return NextResponse.json({ project, screen, url });
  }

  const project = await updateProjectScreenshot(id, url);
  return NextResponse.json({ project });
}
