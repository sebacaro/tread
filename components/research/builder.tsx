'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  ADDABLE_TYPES, BLOCK_LABELS, MAX_BLOCKS, answerableBlocks, isFixed, newBlock, publicBlocks, validateBlocks, variantBlock,
  type AnswerValue, type Block, type BlockType, type StudyStatus,
} from '@/lib/research/blocks';
import type { VariantId } from '@/lib/research/tasks';
import type { Look } from '@/lib/research/settings';
import { RulesEditor, TypeSettings } from './block-settings';
import { BlockView } from './block-view';
import type { Configure } from './method-settings';
import { Modal } from './modal';
import { PrototypeSettings, VariantSettings } from './prototype-settings';
import { Runner } from './runner';
import { api } from './shared';
import { FIELD, FOCUS_RING, LINK, PAGE, PANEL, PRIMARY, QUIET, SECONDARY, StatusBadge, StudyTabs } from './ui';

export type BuilderStudy = { id: string; title: string; status: StudyStatus; shareSlug: string; revision: number; blocks: Block[]; look: Look };
export type PrototypeProject = { id: string; name: string; prototypeUrl: string | null; status: string };

const LABEL = 'block text-sm font-medium text-slate-800';

export function Builder({ study, projects }: { study: BuilderStudy; projects: PrototypeProject[] }) {
  const router = useRouter();
  const [title, setTitle] = useState(study.title);
  const [blocks, setBlocks] = useState(study.blocks);
  const [status, setStatus] = useState(study.status);
  const [revision, setRevision] = useState(study.revision);
  const [saved, setSaved] = useState(() => JSON.stringify([study.title, study.blocks]));
  const [selectedId, setSelectedId] = useState(study.blocks[0]?.id);
  const [dragId, setDragId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(false);
  // The A/B side being edited is also the one shown in the phone frame.
  const [variant, setVariant] = useState<VariantId>('A');

  const dirty = saved !== JSON.stringify([title, blocks]);
  const errors = validateBlocks(blocks);
  const selected = blocks.find((block) => block.id === selectedId) ?? blocks[0];
  const position = blocks.indexOf(selected);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const change = (patch: Partial<Block>) => setBlocks((all) => all.map((block) => block.id === selected.id ? { ...block, ...patch } : block));
  // Merges into the latest state: an image upload finishes after other edits were made.
  const configure: Configure = (patch) => {
    const { id } = selected;
    setBlocks((all) => all.map((block) => {
      if (block.id !== id) return block;
      const merged = { ...block.config, ...(typeof patch === 'function' ? patch(block.config) : patch) };
      return { ...block, config: Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined && value !== '')) };
    }));
  };

  /** Moves a block to another position, keeping welcome first and thank_you last. */
  function move(id: string, to: number) {
    setBlocks((all) => {
      const from = all.findIndex((block) => block.id === id);
      if (from < 0 || isFixed(all[from].type) || to < 1 || to > all.length - 2) return all;
      const next = [...all];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });
  }

  function insert(block: Block) {
    setBlocks((all) => [...all.slice(0, -1), block, ...all.slice(-1)]);
    setSelectedId(block.id);
  }

  async function save() {
    if (!title.trim()) throw new Error('El estudio necesita un nombre.');
    if (!dirty) return revision;
    const result = await api<{ revision: number }>(`/api/research/studies/${study.id}`, 'PUT', { title, blocks, revision });
    setRevision(result.revision);
    setSaved(JSON.stringify([title, blocks]));
    return result.revision;
  }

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

  const post = (body: unknown) => api(`/api/research/studies/${study.id}/status`, 'POST', body);
  const publish = () => run(async () => {
    const current = await save();
    await post({ action: 'publish', revision: current });
    setStatus('live');
    router.refresh();
    return 'Publicado. Los participantes nuevos ven esta versión.';
  });
  const setLive = (live: boolean) => run(async () => {
    await post({ action: live ? 'resume' : 'stop' });
    setStatus(live ? 'live' : 'stopped');
    router.refresh();
    return live ? 'El estudio volvió a aceptar participantes.' : 'Estudio detenido. No acepta participantes nuevos.';
  });
  const copyLink = (test: boolean) => run(async () => {
    const link = `${window.location.origin}/s/${study.shareSlug}${test ? '?test=1' : ''}`;
    await navigator.clipboard.writeText(link).catch(() => { throw new Error(`No se pudo copiar. El link es ${link}`); });
    return test ? 'Link de prueba copiado.' : 'Link para participantes copiado.';
  });

  const resolved = (block: Block): Block => block.config.projectId
    ? { ...block, config: { ...block.config, url: projects.find((project) => project.id === block.config.projectId)?.prototypeUrl ?? undefined } }
    : block;

  return (
    <div className="text-slate-900">
      <div className="border-b border-slate-200 bg-white">
        <div className={`${PAGE} pt-5`}>
          <Link href="/research" className={`${LINK} text-sm`}>← Investigación</Link>
          <div className="mt-2 flex flex-col gap-3 xl:flex-row xl:items-center">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="sr-only">Editar estudio</h1>
              <textarea name="title" aria-label="Nombre del estudio" value={title} maxLength={500} rows={1} autoComplete="off"
                onChange={(event) => setTitle(event.target.value.replace(/\n/g, ' '))}
                onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
                className={`-mx-2 min-w-0 flex-1 basis-full resize-none field-sizing-content rounded-lg border border-transparent bg-transparent px-2 py-1 text-xl font-semibold tracking-tight hover:border-slate-300 sm:basis-0 sm:text-2xl ${FOCUS_RING}`} />
              <StatusBadge status={status} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <p aria-live="polite" className={`mr-1 text-sm ${dirty ? 'font-medium text-amber-800' : 'text-slate-600'}`}>{dirty ? 'Cambios sin guardar' : 'Guardado'}</p>
              <button type="button" onClick={() => setPreview(true)} className={SECONDARY}>Vista previa</button>
              <button type="button" disabled={busy || !dirty} onClick={() => run(async () => { await save(); return 'Cambios guardados.'; })} className={SECONDARY}>Guardar</button>
              <button type="button" disabled={busy || errors.length > 0} onClick={publish} className={PRIMARY}>
                {status === 'draft' ? 'Publicar' : 'Publicar cambios'}
              </button>
            </div>
          </div>
          <div className="mt-3"><StudyTabs id={study.id} current="edit" /></div>
        </div>
      </div>

      <div className={`${PAGE} py-6`}>
        <div aria-live="polite">
          {message && <p className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{message}</p>}
          {error && <p className="mb-4 rounded-lg bg-rose-50 px-4 py-3 text-sm break-words text-rose-900">{error}</p>}
        </div>
        {errors.length > 0 && (
          <p className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Para publicar falta completar {errors.length === 1 ? '1 dato' : `${errors.length} datos`}.{' '}
            {errors[0].blockId
              ? <button type="button" onClick={() => setSelectedId(errors[0].blockId!)} className={`${LINK} text-amber-950 underline`}>Ir al bloque</button>
              : errors[0].message}
          </p>
        )}
        {status !== 'draft' && (
          <div className={`${PANEL} mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm`}>
            <span className="min-w-0 text-slate-700">Link público <code translate="no" className="rounded bg-slate-100 px-2 py-1 break-all">/s/{study.shareSlug}</code></span>
            <button type="button" disabled={busy} onClick={() => copyLink(false)} className={SECONDARY}>Copiar link</button>
            <button type="button" disabled={busy} onClick={() => copyLink(true)} className={QUIET}>Copiar link de prueba</button>
            <button type="button" disabled={busy} onClick={() => setLive(status === 'stopped')} className={`${QUIET} ml-auto ${status === 'live' ? 'text-rose-700' : ''}`}>
              {status === 'live' ? 'Detener estudio' : 'Reanudar estudio'}
            </button>
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)] xl:grid-cols-[16rem_minmax(0,1fr)_20rem]">
          <nav aria-label="Estructura del estudio" className="lg:row-span-2 xl:row-span-1">
            <h2 className="mb-2 text-sm font-semibold text-slate-700">Estructura</h2>
            <ol className="space-y-1.5">
              {blocks.map((block, index) => {
                const active = block.id === selected.id;
                return (
                  <li key={block.id} draggable={!isFixed(block.type)}
                    onDragStart={(event) => { setDragId(block.id); event.dataTransfer.effectAllowed = 'move'; }}
                    onDragOver={(event) => { if (dragId && !isFixed(block.type)) event.preventDefault(); }}
                    onDrop={() => { if (dragId) move(dragId, index); setDragId(null); }}
                    onDragEnd={() => setDragId(null)}
                    className={`rounded-lg border bg-white ${active ? 'border-blue-600 ring-1 ring-blue-600' : 'border-slate-200'} ${isFixed(block.type) ? '' : 'cursor-grab'}`}>
                    <button type="button" aria-current={active ? 'true' : undefined} onClick={() => setSelectedId(block.id)}
                      className={`flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left ${FOCUS_RING}`}>
                      <span aria-hidden className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold tabular-nums ${active ? 'bg-blue-700 text-white' : 'bg-slate-100 text-slate-700'}`}>{index + 1}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{block.title || 'Sin título'}</span>
                        <span className="block text-xs text-slate-600">{BLOCK_LABELS[block.type]}{isFixed(block.type) ? ' · fijo' : ''}</span>
                        {!!block.rules?.length && !isFixed(block.type) && <span className="block text-xs font-medium text-blue-800">Con lógica</span>}
                        {errors.some((item) => item.blockId === block.id) && <span className="block text-xs font-medium text-rose-700">Falta completar</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <h3 className="mt-5 mb-2 text-sm font-semibold text-slate-700">Agregar bloque</h3>
            <div className="grid grid-cols-2 gap-1.5">
              {ADDABLE_TYPES.map((type: BlockType) => (
                <button key={type} type="button" disabled={blocks.length >= MAX_BLOCKS} onClick={() => insert(newBlock(type))} className={`${SECONDARY} py-2 text-center leading-tight`}>
                  {BLOCK_LABELS[type]}
                </button>
              ))}
            </div>
          </nav>

          <section aria-labelledby="editor-heading" className={`${PANEL} h-fit space-y-5 p-5 sm:p-6`}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 id="editor-heading" className="font-semibold">{position + 1}. {BLOCK_LABELS[selected.type]}</h2>
              {!isFixed(selected.type) && (
                <div className="flex flex-wrap gap-1">
                  <button type="button" disabled={position <= 1} onClick={() => move(selected.id, position - 1)} className={QUIET}>Subir</button>
                  <button type="button" disabled={position >= blocks.length - 2} onClick={() => move(selected.id, position + 1)} className={QUIET}>Bajar</button>
                  <button type="button" disabled={blocks.length >= MAX_BLOCKS} onClick={() => insert({ ...selected, id: crypto.randomUUID() })} className={QUIET}>Duplicar</button>
                  <button type="button" onClick={() => { setBlocks((all) => all.filter((block) => block.id !== selected.id)); setSelectedId(blocks[position - 1].id); }} className={`${QUIET} text-rose-700`}>Eliminar</button>
                </div>
              )}
            </div>
            <label className={LABEL}>
              Título
              <input name="block-title" value={selected.title} maxLength={500} autoComplete="off" onChange={(event) => change({ title: event.target.value })} className={FIELD} />
            </label>
            <label className={LABEL}>
              Descripción <span className="font-normal text-slate-600">(opcional)</span>
              <textarea name="block-description" value={selected.description} maxLength={5000} rows={3} onChange={(event) => change({ description: event.target.value })} className={FIELD} />
            </label>
            {selected.type === 'opinion_scale' && (
              <div className="grid grid-cols-2 gap-3">
                {(['min', 'max'] as const).map((key) => (
                  <label key={key} className={LABEL}>
                    {key === 'min' ? 'Valor mínimo' : 'Valor máximo'}
                    <input name={key} type="number" inputMode="numeric" min={0} max={10} value={selected.config[key] ?? ''}
                      onChange={(event) => {
                        const value = event.target.valueAsNumber;
                        configure({ [key]: Number.isInteger(value) && value >= 0 && value <= 10 ? value : undefined });
                      }} className={FIELD} />
                  </label>
                ))}
                {(['minLabel', 'maxLabel'] as const).map((key) => (
                  <label key={key} className={LABEL}>
                    {key === 'minLabel' ? 'Texto del mínimo' : 'Texto del máximo'}
                    <input name={key} value={selected.config[key] ?? ''} maxLength={100} autoComplete="off" placeholder={key === 'minLabel' ? 'Ej.: Muy difícil…' : 'Ej.: Muy fácil…'}
                      onChange={(event) => configure({ [key]: event.target.value })} className={FIELD} />
                  </label>
                ))}
              </div>
            )}
            {selected.type === 'prototype' && <PrototypeSettings key={`proto:${selected.id}`} studyId={study.id} block={selected} configure={configure} projects={projects} />}
            {selected.type === 'variant_comparison' && <VariantSettings key={`ab:${selected.id}`} studyId={study.id} block={selected} configure={configure} variant={variant} onVariant={setVariant} />}
            <TypeSettings key={selected.id} studyId={study.id} block={selected} configure={configure} />
            {!isFixed(selected.type) && (
              <label className="flex cursor-pointer items-center gap-3 text-sm font-medium text-slate-800">
                <input type="checkbox" checked={selected.required} onChange={(event) => change({ required: event.target.checked })} className={`h-4 w-4 accent-blue-700 ${FOCUS_RING}`} />
                Obligatorio
              </label>
            )}
            {!isFixed(selected.type) && <RulesEditor block={selected} blocks={blocks} onChange={(rules) => change({ rules })} />}
            {errors.filter((item) => item.blockId === selected.id).map((item) => <p key={item.message} role="alert" className="text-sm text-rose-700">{item.message}</p>)}
          </section>

          <aside aria-label="Así lo ve el participante" className="lg:col-start-2 xl:col-start-auto">
            <h2 className="mb-2 text-sm font-semibold text-slate-700">Así lo ve el participante</h2>
            <div className="mx-auto max-w-xs rounded-[2rem] border-8 border-zinc-900 bg-white p-4 xl:sticky xl:top-6">
              <BlockPreview key={`${selected.id}:${variant}`} block={variantBlock(resolved(selected), variant)} steps={answerableBlocks(blocks).map((block) => block.id)}
                variant={selected.type === 'variant_comparison' ? variant : undefined} />
            </div>
          </aside>
        </div>
      </div>

      {preview && (
        <Modal title="Vista previa: no se registran respuestas" onClose={() => setPreview(false)} className="flex h-[90dvh] max-w-5xl flex-col">
          <button type="button" onClick={() => setPreview(false)} className={`${SECONDARY} mb-4 self-start`}>Cerrar vista previa</button>
          <div className="flex min-h-0 flex-1 flex-col overflow-auto rounded-xl border border-slate-200">
            <Runner preview={{ title, blocks: publicBlocks(blocks.map(resolved)), look: study.look }} />
          </div>
        </Modal>
      )}
    </div>
  );
}

/** One block inside the phone frame. Clicking around here records nothing. */
function BlockPreview({ block, steps, variant }: { block: Block; steps: string[]; variant?: VariantId }) {
  const [draft, setDraft] = useState<AnswerValue>({});
  const step = steps.indexOf(block.id);
  const button = <div aria-hidden className="mt-6 rounded-lg bg-blue-700 py-2.5 text-center text-sm font-semibold text-white">{block.type === 'welcome' ? 'Comenzar' : 'Continuar'}</div>;
  if (block.type === 'welcome' || block.type === 'thank_you') {
    return (
      <div className="py-6 text-center">
        <p className="text-xl font-semibold text-balance break-words">{block.title || 'Sin título'}</p>
        <p className="mt-2 text-sm whitespace-pre-wrap break-words text-slate-700">
          {block.description || (block.type === 'thank_you' ? 'Tus respuestas quedaron registradas. Puedes cerrar esta ventana.' : '')}
        </p>
        {block.type === 'welcome' && (
          <>
            <p className="mt-4 rounded-lg border border-slate-300 p-3 text-left text-xs text-slate-700">☐ Acepto participar y que se registren mis respuestas de forma anónima.</p>
            {button}
          </>
        )}
      </div>
    );
  }
  return (
    <div className="text-sm">
      <p className="mb-3 text-xs font-medium text-slate-600">Paso {step + 1} de {steps.length}{variant ? ` · variante ${variant}` : ''}</p>
      <BlockView block={block} value={draft} onChange={setDraft} imageBase="/api/research/images" prototype={
        <div className="mt-4 flex h-48 items-center justify-center rounded-lg border border-dashed border-slate-400 bg-slate-100 px-3 text-center text-xs break-all text-slate-700">
          {block.config.url ? `Aquí se muestra ${block.config.url}` : 'Aquí se muestra el prototipo'}
        </div>
      } />
      {button}
      {!!draft.clicks?.length && <button type="button" onClick={() => setDraft({})} className={`${QUIET} mt-2 w-full`}>Volver a la pantalla inicial</button>}
    </div>
  );
}
