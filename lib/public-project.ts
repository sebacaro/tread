import { NextResponse } from 'next/server';
import { clientIp } from '@/lib/client-ip';
import { demoProjectServed } from '@/lib/demo';
import { getProjectByToken } from '@/lib/projects';
import { invalidTokenRatelimit } from '@/lib/ratelimit';

export async function getPublicProject(request: Request, route: string) {
  const token = request.headers.get('x-project-token');
  const ip = clientIp(request.headers);
  const found = token && token.length <= 256 ? await getProjectByToken(token) : null;
  // The demo project takes data only while the demo is on; otherwise its public token is dead.
  const project = found && demoProjectServed(found.id) ? found : null;
  if (project) return { project, ip };
  // Invalid tokens have their own small IP budget and never consume a project's budget.
  const result = await invalidTokenRatelimit.limit(`${route}:${ip}`);
  return { response: NextResponse.json({ error: result.success ? 'unauthorized' : 'rate limited' }, {
    status: result.success ? 401 : 429,
    ...(!result.success ? { headers: { 'Retry-After': String(Math.max(1, Math.ceil((result.reset - Date.now()) / 1000))) } } : {}),
  }) };
}
