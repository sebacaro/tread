import { fromGuest } from '@/lib/guest-request';
import { headers } from 'next/headers';
import { DEMO_PROJECT_ID } from '@/lib/demo';
import { validateInvitation } from '@/lib/replay-invitations';
import { notFound, redirect } from 'next/navigation';
import { demoProjectServed } from '@/lib/demo';
import { getProjectBySlug } from '@/lib/projects';
import { allowedReturn } from '@/lib/participant-return';
import { prototypeUrl } from '@/lib/prototype-url';

// Every visit does a fresh DB lookup by slug and then redirects — there's no static
// shell to prerender, so this route is allowed to block instead of streaming.
export const instant = false;

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-zinc-950 px-4">
      <div className="max-w-sm rounded-[2rem] border border-white/10 bg-zinc-900/70 p-10 text-center">
        <h1 className="text-lg font-semibold text-white">{title}</h1>
        <p className="mt-2 text-sm text-zinc-400">{body}</p>
      </div>
    </div>
  );
}

export default async function SharePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ pt?: string; ref?: string; invite?: string; return_to?: string | string[] }>;
}) {
  const { slug } = await params;
  const { pt, ref, invite, return_to: returnTo } = await searchParams;

  const project = await getProjectBySlug(slug);
  if (!project || project.ingestToken !== pt || !demoProjectServed(project.id)) notFound();

  if (await fromGuest((await headers()).get('cookie'))) {
    if (project.id !== DEMO_PROJECT_ID || project.status !== 'active') notFound();
    redirect('/demo/kora');
  }
  // A stored address that is not a plain web address (a row saved before this rule may hold any
  // URL, a user name and password too) is never where a participant is sent.
  const prototype = prototypeUrl(project.prototypeUrl);
  if (!prototype) {
    return (
      <Message
        title="Prototipo no configurado"
        body="Este estudio todavía no tiene una URL de prototipo asociada."
      />
    );
  }

  if (project.status !== 'active') {
    return (
      <Message
        title="Estudio no disponible"
        body="Este estudio no está aceptando participantes en este momento."
      />
    );
  }

  const target = new URL(prototype);
  if (ref) target.searchParams.set('ref', ref);
  // An invalid return URL or missing configuration must not block participation.
  const back = allowedReturn(returnTo);
  if (back) target.searchParams.set('return_to', back);
  if (invite) {
    let valid = false;
    try { valid = !(await validateInvitation(invite, project.id)).reason; } catch { /* Participation continues without replay permission. */ }
    if (valid) {
      let fragment = new URLSearchParams(target.hash.slice(1));
      const reserved = fragment.has('pt_moderator') || fragment.has('pt_session');
      if (!reserved) { fragment = new URLSearchParams(); fragment.set('pt_hash', target.hash.slice(1)); }
      fragment.set('pt_invite', invite);
      target.hash = fragment.toString();
    }
  }
  redirect(target.toString());
}
