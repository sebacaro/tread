import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { readScreenshot, storageErrorResponse } from '@/lib/storage';

// Screenshots in object storage are private. Only a signed-in reader can open them.
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;
  const { name } = await params;
  if (access.guest) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  let image: Awaited<ReturnType<typeof readScreenshot>>;
  try {
    image = await readScreenshot(name);
  } catch (error) {
    const response = storageErrorResponse(error);
    if (response) return response;
    throw error;
  }
  if (!image) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return new Response(image.bytes, { headers: {
    'Content-Type': image.contentType,
    // Names are never reused; the private cache avoids fetching the same image again.
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  } });
}
