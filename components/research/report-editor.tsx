'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { filtersQuery, parseFilters, type Filters } from '@/lib/research/filters';
import type { ReportConfig } from '@/lib/research/report';
import { FilterFields, type AnswerFilter } from './filter-fields';
import { api } from './shared';
import { DANGER, FIELD, FOCUS_RING, PANEL, PRIMARY, SECONDARY } from './ui';


export function ReportEditor({ studyId, config, token, blocks, answers, hasTasks }: {
  studyId: string;
  config: ReportConfig;
  token: string | null;
  blocks: { id: string; title: string; kind: string }[];
  answers: AnswerFilter[];
  hasTasks: boolean;
}) {
  const router = useRouter();
  const [hidden, setHidden] = useState(config.hidden);
  const [notes, setNotes] = useState(config.notes);
  const [filters, setFilters] = useState<Filters>(config.filters);
  const [link, setLink] = useState(token);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setMessage(await action());
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const url = () => `${location.origin}/r/${link}`;

  const save = () => run(async () => {
    // Only what belongs to blocks that still exist.
    const known = new Set(blocks.map((block) => block.id));
    await api(`/api/research/studies/${studyId}/report`, 'PUT', {
      hidden: hidden.filter((id) => known.has(id)),
      notes: Object.fromEntries(Object.entries(notes).filter(([id, note]) => known.has(id) && note.trim())),
      filters,
    } satisfies ReportConfig);
    setDirty(false);
    router.refresh();
    return link ? 'Reporte guardado. El link público ya muestra los cambios.' : 'Reporte guardado.';
  });

  const share = (shared: boolean) => run(async () => {
    const { token: next } = await api<{ token: string | null }>(`/api/research/studies/${studyId}/report`, 'POST', { shared });
    setLink(next);
    return shared ? 'Link público creado.' : 'Link revocado. Quien lo tenga ya no puede abrir el reporte.';
  });

  const copy = () => run(async () => {
    await navigator.clipboard.writeText(url()).catch(() => { throw new Error('No se pudo copiar. Selecciona el link y cópialo a mano.'); });
    return 'Link copiado.';
  });

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <section className={`${PANEL} space-y-3 p-5 sm:p-6`}>
        <h2 className="font-semibold">Link público</h2>
        <p className="text-sm text-slate-600">
          Cualquier persona con el link ve las cifras agregadas y las notas, sin iniciar sesión. No muestra respuestas escritas,
          participantes ni sesiones de prueba. Los textos de tus preguntas, opciones, tarjetas e imágenes sí se ven.
        </p>
        {link ? (
          <>
            <input readOnly aria-label="Link público del reporte" value={`/r/${link}`} onFocus={(event) => event.target.select()} className={FIELD} />
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={copy} className={SECONDARY}>Copiar link</button>
              <a href={`/r/${link}`} target="_blank" rel="noreferrer" className={SECONDARY}>Abrir</a>
              <button type="button" disabled={busy} onClick={() => share(false)} className={DANGER}>Revocar link</button>
            </div>
          </>
        ) : (
          <button type="button" disabled={busy} onClick={() => share(true)} className={SECONDARY}>Crear link público</button>
        )}
      </section>

      <form className="space-y-4" onChange={() => setDirty(true)} onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <section className={`${PANEL} space-y-3 p-5 sm:p-6`}>
          <h2 className="font-semibold">Qué participantes cuentan</h2>
          {/* Read as a query, so the report and the results understand filters the same way. */}
          <div onChange={(event) => {
            const form = (event.target as HTMLInputElement).form!;
            setFilters(parseFilters(new URLSearchParams([...new FormData(form)].map(([key, value]) => [key, String(value)]))));
          }}>
            <FilterFields filters={config.filters} answers={answers} hasTasks={hasTasks} />
          </div>
        </section>

        <section className={`${PANEL} divide-y divide-slate-200`}>
          <h2 className="px-5 py-4 font-semibold sm:px-6">Bloques y notas</h2>
          {blocks.map((block, index) => {
            const included = !hidden.includes(block.id);
            return (
              <fieldset key={block.id} className="px-5 py-4 sm:px-6">
                <legend className="sr-only">{block.title}</legend>
                <p className="text-xs font-medium text-slate-600">{index + 1} · {block.kind}</p>
                <p className="font-medium break-words">{block.title}</p>
                <label className="mt-1 flex min-h-8 w-fit cursor-pointer items-center gap-2 text-sm">
                  <input type="checkbox" checked={included} className={`h-4 w-4 accent-blue-700 ${FOCUS_RING}`}
                    onChange={(event) => setHidden(event.target.checked ? hidden.filter((id) => id !== block.id) : [...hidden, block.id])} />
                  Incluir en el reporte
                </label>
                {included && (
                  <label className="mt-2 block text-sm font-medium text-slate-800">
                    Nota visible en el reporte
                    <textarea rows={2} maxLength={5000} value={notes[block.id] ?? ''} onChange={(event) => setNotes({ ...notes, [block.id]: event.target.value })}
                      placeholder="Qué hallazgo quieres destacar. No incluyas datos de participantes." className={FIELD} />
                  </label>
                )}
              </fieldset>
            );
          })}
        </section>

        <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-3 border-t border-slate-200 bg-slate-50/95 px-4 py-3 sm:mx-0 sm:rounded-xl sm:border">
          <button type="submit" disabled={busy} className={PRIMARY}>{busy ? 'Guardando…' : 'Guardar reporte'}</button>
          <a href={`/research/${studyId}/report/preview`} className={SECONDARY}>Vista previa y PDF</a>
          <a href={`/research/${studyId}/results?${filtersQuery(filters)}`} className={SECONDARY}>Ver en resultados</a>
          {dirty && <span className="text-sm text-amber-800">Hay cambios sin guardar.</span>}
          <span role="status" className="text-sm text-emerald-800">{message}</span>
          {error && <span role="alert" className="text-sm text-rose-800">{error}</span>}
        </div>
      </form>
    </div>
  );
}
