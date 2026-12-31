import { NextResponse } from 'next/server';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { readReplayChunk, ReplayError } from '@/lib/replay';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; sid: string; seq: string }> }) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;
  const { id, sid, seq } = await params;
  if (!isSessionId(id) || !isSessionId(sid) || !/^(0|[1-9]\d*)$/.test(seq) || Number(seq) > 2147483647) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  const hidden = projectOutOfScope(access, id);
  if (hidden) return hidden;
  // The guest opens only the sessions the demo seed made.
  if (access.guest) return NextResponse.json({ error: 'not found' }, { status: 404 });
  let blob;
  try {
    blob = await readReplayChunk(id, sid, Number(seq));
  } catch (error) {
    if (error instanceof ReplayError) return NextResponse.json({ error: error.message, message: 'El almacenamiento de grabaciones está temporalmente no disponible. Los resultados del estudio siguen disponibles.' }, { status: error.status });
    throw error;
  }
  if (!blob || blob.statusCode !== 200) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return new Response(blob.stream, { headers: {
    'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}
