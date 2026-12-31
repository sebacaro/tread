import Link from 'next/link';
import { connection } from 'next/server';
import { AccessTokens } from '@/components/research/access-tokens';
import { LINK, PAGE } from '@/components/research/ui';
import { listTokens } from '@/lib/api-tokens';
import { requirePageRole } from '@/lib/page-access';
import { can, normalizeRole, ROLE_LABELS } from '@/lib/roles';

export const instant = false;

const date = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export default async function ResearchAccessPage() {
  await connection();
  const access = await requirePageRole('viewer');
  const guest = access.guest === true;
  const tokens = guest ? [] : await listTokens(access);
  return (
    <div className={`${PAGE} space-y-6 py-8 text-slate-900`}>
      <header>
        <Link href="/research" className={`${LINK} text-sm`}>← Investigación</Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Acceso MCP</h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-600">
          Un token deja que un asistente lea tus estudios y sus respuestas, incluidas las escritas por participantes.
          No puede cambiar nada. Si quien lo creó pierde acceso, deja de funcionar.
        </p>
      </header>
      {guest
        ? <p className="text-sm text-slate-600">El modo invitado no crea tokens de acceso.</p>
        : <AccessTokens showOwner={can(access.role, 'owner')} tokens={tokens.map((token) => ({
          id: token.id, name: token.name, email: token.email, role: ROLE_LABELS[normalizeRole(token.role)],
          created: date.format(token.createdAt), used: token.lastUsedAt ? date.format(token.lastUsedAt) : null,
        }))} />}
    </div>
  );
}
