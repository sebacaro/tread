'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Modal } from './modal';
import { api } from './shared';
import { DANGER, EmptyState, FIELD, PANEL, PRIMARY, QUIET, SECONDARY } from './ui';

type Token = { id: string; name: string; email: string; role: string; created: string; used: string | null };

export function AccessTokens({ tokens, showOwner }: { tokens: Token[]; showOwner: boolean }) {
  const router = useRouter();
  const [created, setCreated] = useState('');
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState<Token | null>(null);

  return (
    <>
      <form className="flex max-w-2xl flex-wrap items-end gap-3" onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        setPending(true);
        setError('');
        try {
          const { token } = await api<{ token: string }>('/api/research/tokens', 'POST', { name: new FormData(form).get('name') });
          setCreated(token);
          setCopied(false);
          form.reset();
          router.refresh();
        } catch (cause) {
          setError((cause as Error).message);
        } finally {
          setPending(false);
        }
      }}>
        <label className="block min-w-0 flex-1 text-sm font-medium text-slate-800">
          Nombre del token
          <input name="name" required maxLength={100} autoComplete="off" placeholder="Ej.: Claude en mi notebook…" className={FIELD} />
        </label>
        <button type="submit" disabled={pending} className={PRIMARY}>{pending ? 'Creando…' : 'Crear token'}</button>
      </form>
      <p aria-live="polite" className="text-sm text-rose-700">{error}</p>

      {created && (
        <section aria-labelledby="new-token" className="max-w-2xl rounded-xl border border-amber-300 bg-amber-50 p-4">
          <h2 id="new-token" className="font-semibold text-amber-950">Copia el token ahora</h2>
          <p className="mt-1 text-sm text-amber-900">No se vuelve a mostrar. Guárdalo en la configuración del MCP como <code>RESEARCH_API_TOKEN</code>.</p>
          <input readOnly value={created} aria-label="Token nuevo" onFocus={(event) => event.currentTarget.select()} className={`${FIELD} mt-3 font-mono`} />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={SECONDARY} onClick={() => navigator.clipboard.writeText(created).then(() => setCopied(true), () => setError('No se pudo copiar. Selecciona el texto y cópialo.'))}>
              {copied ? 'Copiado' : 'Copiar'}
            </button>
            <button type="button" className={QUIET} onClick={() => setCreated('')}>Ya lo guardé</button>
          </div>
        </section>
      )}

      {tokens.length === 0 ? (
        <EmptyState title="No hay tokens activos"><p>Crea uno para conectar el servidor MCP.</p></EmptyState>
      ) : (
        <ul className={`${PANEL} divide-y divide-slate-200`}>
          {tokens.map((token) => (
            <li key={token.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="min-w-0">
                <p className="font-medium break-words">{token.name}</p>
                <p className="text-sm break-words text-slate-600">
                  {showOwner ? `${token.email} · ` : ''}Creado como {token.role} el {token.created} · {token.used ? `Último uso ${token.used}` : 'Sin usar'}
                </p>
              </div>
              <button type="button" onClick={() => setRevoking(token)} aria-label={`Revocar ${token.name}`} className={`${QUIET} self-start text-rose-700 sm:self-auto`}>Revocar</button>
            </li>
          ))}
        </ul>
      )}

      {revoking && (
        <Modal title="Revocar token" onClose={() => setRevoking(null)}>
          <p className="text-sm break-words text-slate-700">
            <strong>{revoking.name}</strong> deja de funcionar de inmediato. No se puede deshacer.
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" onClick={() => setRevoking(null)} className={QUIET}>Cancelar</button>
            <button type="button" className={DANGER} onClick={async () => {
              const { id } = revoking;
              setRevoking(null);
              setError('');
              try {
                await api(`/api/research/tokens/${id}`, 'DELETE');
              } catch (cause) {
                setError((cause as Error).message);
              }
              router.refresh();
            }}>Revocar token</button>
          </div>
        </Modal>
      )}
    </>
  );
}
