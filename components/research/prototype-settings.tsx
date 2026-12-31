'use client';

// Builder fields of a prototype: where it comes from, its screens and zones, and the task goal.
// Used by the prototype block and by each side of an A/B comparison.
import { useState } from 'react';
import type { Block } from '@/lib/research/blocks';
import {
  MAX_HOTSPOTS, MAX_PATH_SCREENS, MAX_PATHS, MAX_SCREENS, targetsOf, VARIANT_IDS,
  type Goal, type Hotspot, type Prototype, type Screen, type Variant, type VariantId,
} from '@/lib/research/tasks';
import type { PrototypeProject } from './builder';
import { FILE_INPUT, IMAGE_TYPES, RectEditor, uploadImage, type Configure } from './method-settings';
import { FIELD, FOCUS_RING, QUIET, SECONDARY } from './ui';

const LABEL = 'block text-sm font-medium text-slate-800';
const CHECK = `h-4 w-4 accent-blue-700 ${FOCUS_RING}`;

type Source = Prototype & { projectId?: string };
type Update = (change: (source: Source) => Source) => void;

function SourceEditor({ studyId, source, update, projects }: { studyId: string; source: Source; update: Update; projects?: PrototypeProject[] }) {
  const kind = source.screens ? 'screens' : source.projectId ?? 'url';
  function choose(next: string) {
    if (source.screens?.length && !window.confirm('Se quitarán las pantallas, sus zonas y el objetivo de este prototipo. ¿Continuar?')) return;
    update((current) => ({
      ...current, url: undefined, start: undefined, goal: undefined,
      screens: next === 'screens' ? [] : undefined,
      projectId: next === 'screens' || next === 'url' ? undefined : next,
    }));
  }
  return (
    <div className="space-y-5">
      <label className={LABEL}>
        Origen del prototipo
        <select value={kind} onChange={(event) => choose(event.target.value)} className={FIELD}>
          <option value="url">URL externa</option>
          <option value="screens">Pantallas (imágenes) con zonas clicables</option>
          {projects?.map((project) => <option key={project.id} value={project.id}>Estudio de Tread: {project.name}{project.status === 'active' ? '' : ' (inactivo)'}</option>)}
        </select>
        <span className="mt-1 block font-normal text-slate-600">
          {kind === 'screens' ? 'Se registran los clics y el recorrido de cada persona.'
            : projects ? 'Con un estudio de Tread también se registran clics y grabación.' : 'Con una URL externa solo se registra que la persona terminó.'}
        </span>
      </label>
      {kind === 'url' && (
        <label className={LABEL}>
          URL del prototipo
          <input type="url" spellCheck={false} autoComplete="off" value={source.url ?? ''} maxLength={2000} placeholder="https://…"
            onChange={(event) => update((current) => ({ ...current, url: event.target.value }))} className={FIELD} />
        </label>
      )}
      <label className={LABEL}>
        Instrucciones de la tarea
        <textarea value={source.instructions ?? ''} maxLength={5000} rows={3} placeholder="Ej.: Encuentra el horario de atención…"
          onChange={(event) => update((current) => ({ ...current, instructions: event.target.value }))} className={FIELD} />
      </label>
      {source.screens && (
        <>
          <ScreenEditor studyId={studyId} source={source} update={update} />
          {source.screens.length > 0 && <GoalEditor source={source} update={update} />}
        </>
      )}
    </div>
  );
}

/** Takes a screen out of the goal and of every zone that led to it. */
function without(source: Source, id: string): Source {
  const screens = source.screens!.filter((screen) => screen.id !== id)
    .map((screen) => ({ ...screen, hotspots: screen.hotspots.map((spot) => spot.target === id ? { ...spot, target: undefined } : spot) }));
  const goal = source.goal && {
    ...source.goal,
    ...(source.goal.screens ? { screens: source.goal.screens.filter((item) => item !== id) } : {}),
    ...(source.goal.paths ? { paths: source.goal.paths.filter((path) => !path.includes(id)) } : {}),
  };
  return { ...source, screens, goal, start: source.start === id ? screens[0]?.id : source.start };
}

function ScreenEditor({ studyId, source, update }: { studyId: string; source: Source; update: Update }) {
  const screens = source.screens!;
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const full = screens.length >= MAX_SCREENS;
  const edit = (id: string, change: (screen: Screen) => Screen) =>
    update((current) => ({ ...current, screens: current.screens?.map((screen) => screen.id === id ? change(screen) : screen) }));

  async function upload(input: HTMLInputElement) {
    const files = [...input.files ?? []].slice(0, MAX_SCREENS - screens.length);
    if (!files.length) return;
    setError('');
    try {
      // One at a time: each request stays under the size limit and the order is kept.
      for (const [index, file] of files.entries()) {
        setBusy(`Subiendo ${index + 1} de ${files.length}…`);
        const image = await uploadImage(studyId, file);
        const screen: Screen = { id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, '').slice(0, 100), image, hotspots: [] };
        update((current) => current.screens ? { ...current, screens: [...current.screens, screen], start: current.start ?? screen.id } : current);
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      input.value = '';
      setBusy('');
    }
  }
  async function replace(screen: Screen, input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    setError('');
    setBusy('Subiendo…');
    try {
      const image = await uploadImage(studyId, file);
      edit(screen.id, (current) => ({ ...current, image }));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      input.value = '';
      setBusy('');
    }
  }
  const swap = (index: number, delta: number) => update((current) => {
    const next = [...current.screens!];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    return { ...current, screens: next };
  });
  const setStart = (id: string) => update((current) => ({
    ...current,
    start: id,
    // The start cannot be the destination, and paths that began elsewhere no longer apply.
    goal: current.goal && {
      ...current.goal,
      ...(current.goal.screens ? { screens: current.goal.screens.filter((item) => item !== id) } : {}),
      ...(current.goal.paths ? { paths: current.goal.paths.map((path) => path[0] === id ? path : [id]) } : {}),
    },
  }));

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-slate-800">Pantallas <span className="font-normal text-slate-600 tabular-nums">({screens.length} de {MAX_SCREENS})</span></legend>
      <label className={LABEL}>
        <span className="sr-only">Subir pantallas</span>
        <input type="file" multiple accept={IMAGE_TYPES} disabled={!!busy || full} onChange={(event) => void upload(event.currentTarget)} className={FILE_INPUT} />
        <span className="mt-1 block font-normal text-slate-600">
          Puedes elegir varias a la vez. PNG, JPEG, WebP o GIF, hasta 4 MB cada una. Quien tenga el link puede verlas: usa datos ficticios.
        </span>
      </label>
      <p aria-live="polite" className="text-sm text-slate-600">{busy}</p>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <ol className="space-y-2">
        {screens.map((screen, index) => {
          const zones = screen.hotspots.length;
          const expanded = open === screen.id;
          return (
            <li key={screen.id} className={`rounded-lg border ${expanded ? 'border-blue-600' : 'border-slate-200'}`}>
              <div className="flex flex-wrap items-center gap-2 p-2">
                <img src={`/api/research/images/${screen.image}`} alt="" className="h-14 w-14 shrink-0 rounded border border-slate-200 object-cover object-top" />
                <input aria-label={`Nombre de la pantalla ${index + 1}`} value={screen.name} maxLength={100} autoComplete="off" placeholder="Nombre de la pantalla…"
                  onChange={(event) => edit(screen.id, (current) => ({ ...current, name: event.target.value }))} className={`${FIELD} mt-0 min-w-32 flex-1`} />
                <div className="flex w-full flex-wrap items-center gap-x-1">
                  <label className="mr-auto flex min-h-9 cursor-pointer items-center gap-2 text-sm text-slate-800">
                    <input type="radio" checked={source.start === screen.id} onChange={() => setStart(screen.id)} className={CHECK} />
                    Inicial
                  </label>
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : screen.id)} className={`${QUIET} text-blue-800`}>
                    {expanded ? 'Cerrar' : `Zonas (${zones})`}
                  </button>
                  <button type="button" disabled={index === 0} onClick={() => swap(index, -1)} aria-label={`Subir pantalla ${index + 1}`} className={QUIET}>↑</button>
                  <button type="button" disabled={index === screens.length - 1} onClick={() => swap(index, 1)} aria-label={`Bajar pantalla ${index + 1}`} className={QUIET}>↓</button>
                  <button type="button" onClick={() => update((current) => without(current, screen.id))} aria-label={`Quitar pantalla ${index + 1}`} className={`${QUIET} text-rose-700`}>✕</button>
                </div>
              </div>
              {expanded && (
                <div className="space-y-3 border-t border-slate-200 p-3">
                  <p className="text-sm text-slate-600">Arrastra sobre la imagen para marcar una zona clicable y elige a qué pantalla lleva.</p>
                  <RectEditor<Hotspot> image={screen.image} alt={`Pantalla ${screen.name}`} rects={screen.hotspots} max={MAX_HOTSPOTS}
                    onChange={(hotspots) => edit(screen.id, (current) => ({ ...current, hotspots }))} create={(rect) => rect}
                    fields={(spot, at, change) => (
                      <select aria-label={`Destino de la zona ${at + 1}`} value={spot.target ?? ''} onChange={(event) => change({ target: event.target.value || undefined })} className={`${FIELD} mt-0 min-w-0 flex-1`}>
                        <option value="">Lleva a…</option>
                        {screens.map((target, position) => target.id !== screen.id && (
                          <option key={target.id} value={target.id}>{position + 1}. {target.name || 'Sin nombre'}</option>
                        ))}
                      </select>
                    )} />
                  <label className={LABEL}>
                    Texto alternativo <span className="font-normal text-slate-600">(para lectores de pantalla)</span>
                    <input value={screen.imageAlt ?? ''} maxLength={500} autoComplete="off" onChange={(event) => edit(screen.id, (current) => ({ ...current, imageAlt: event.target.value }))} className={FIELD} />
                  </label>
                  <label className={LABEL}>
                    Reemplazar imagen <span className="font-normal text-slate-600">(las zonas se conservan)</span>
                    <input type="file" accept={IMAGE_TYPES} disabled={!!busy} onChange={(event) => void replace(screen, event.currentTarget)} className={FILE_INPUT} />
                  </label>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </fieldset>
  );
}

function GoalEditor({ source, update }: { source: Source; update: Update }) {
  const screens = source.screens!;
  const start = source.start ?? screens[0].id;
  const goal = source.goal;
  const nameOf = (id: string) => screens.find((screen) => screen.id === id)?.name || 'Sin nombre';
  const save = (next: Goal | undefined) => update((current) => ({ ...current, goal: next }));
  const paths = goal?.paths ?? [];
  const savePaths = (next: string[][]) => save({ type: 'path', paths: next });
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-slate-800">Objetivo de la tarea</legend>
      <select aria-label="Tipo de objetivo" value={goal?.type ?? ''} className={FIELD}
        onChange={(event) => save(event.target.value === 'screen' ? { type: 'screen', screens: [] } : event.target.value === 'path' ? { type: 'path', paths: [[start]] } : undefined)}>
        <option value="">Sin objetivo: exploración libre</option>
        <option value="screen">Llegar a una pantalla</option>
        <option value="path">Seguir un recorrido esperado</option>
      </select>
      {goal?.type === 'screen' && (
        <>
          <p className="text-sm text-slate-600">Éxito si termina en una de estas pantallas. Directo si no pasó dos veces por la misma.</p>
          <ul className="space-y-1">
            {screens.filter((screen) => screen.id !== start).map((screen) => (
              <li key={screen.id}>
                <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-slate-800">
                  <input type="checkbox" checked={goal.screens?.includes(screen.id) ?? false} className={CHECK}
                    onChange={(event) => save({ type: 'screen', screens: event.target.checked ? [...goal.screens ?? [], screen.id] : goal.screens?.filter((id) => id !== screen.id) })} />
                  <span className="min-w-0 break-words">{screen.name || 'Sin nombre'}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {goal?.type === 'path' && (
        <>
          <p className="text-sm text-slate-600">Directo si sigue exactamente un recorrido; indirecto si termina donde termina alguno. Cada paso necesita una zona clicable que lleve a él.</p>
          <ol className="space-y-2">
            {paths.map((path, index) => {
              const next = targetsOf(screens.find((screen) => screen.id === path.at(-1)));
              return (
                <li key={index} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-800">Recorrido {index + 1}</span>
                    <button type="button" onClick={() => savePaths(paths.filter((_, at) => at !== index))} className={`${QUIET} text-rose-700`}>Quitar</button>
                  </div>
                  <ol className="space-y-1 text-sm text-slate-800">
                    {path.map((id, step) => <li key={step} className="break-words tabular-nums">{step + 1}. {nameOf(id)}{step === 0 ? ' (inicio)' : ''}</li>)}
                  </ol>
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label={`Agregar paso al recorrido ${index + 1}`} value="" disabled={!next.length || path.length >= MAX_PATH_SCREENS} className={`${FIELD} mt-0 min-w-0 flex-1`}
                      onChange={(event) => savePaths(paths.map((item, at) => at === index ? [...item, event.target.value] : item))}>
                      <option value="">{next.length ? 'Agregar paso…' : 'Sin zonas que sigan'}</option>
                      {next.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
                    </select>
                    <button type="button" disabled={path.length < 2} onClick={() => savePaths(paths.map((item, at) => at === index ? item.slice(0, -1) : item))} className={QUIET}>Quitar último</button>
                  </div>
                </li>
              );
            })}
          </ol>
          <button type="button" disabled={paths.length >= MAX_PATHS} onClick={() => savePaths([...paths, [start]])} className={SECONDARY}>Agregar recorrido</button>
        </>
      )}
    </fieldset>
  );
}

export function PrototypeSettings({ studyId, block, configure, projects }: { studyId: string; block: Block; configure: Configure; projects: PrototypeProject[] }) {
  return <SourceEditor studyId={studyId} source={block.config} projects={projects} update={(change) => configure((config) => change(config))} />;
}

export function VariantSettings({ studyId, block, configure, variant, onVariant }: {
  studyId: string; block: Block; configure: Configure; variant: VariantId; onVariant: (variant: VariantId) => void;
}) {
  const sideOf = (config: Block['config'], id: VariantId): Variant => config.variants?.find((item) => item.id === id) ?? { id };
  const current = sideOf(block.config, variant);
  const other = variant === 'A' ? 'B' : 'A';
  const update: Update = (change) => configure((config) => ({
    variants: VARIANT_IDS.map((id) => {
      const existing = sideOf(config, id);
      if (id !== variant) return existing;
      const { projectId: _projectId, ...next } = change(existing);
      return { ...next, id };
    }),
  }));
  function copy() {
    if ((current.url || current.screens?.length) && !window.confirm(`Se reemplazará la variante ${variant} por una copia de la ${other}. ¿Continuar?`)) return;
    configure((config) => ({
      variants: VARIANT_IDS.map((id) => id === variant ? { ...structuredClone(sideOf(config, other)), id } : sideOf(config, id)),
    }));
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Cada participante ve una sola variante. El servidor las reparte en partes iguales; las sesiones de prueba se reparten aparte.</p>
      <div className="flex flex-wrap items-center gap-2">
        {VARIANT_IDS.map((id) => (
          <button key={id} type="button" aria-pressed={id === variant} onClick={() => onVariant(id)}
            className={`${SECONDARY} aria-pressed:border-zinc-900 aria-pressed:bg-zinc-900 aria-pressed:text-white`}>
            Variante {id}
          </button>
        ))}
        <button type="button" onClick={copy} className={`${QUIET} ml-auto`}>Copiar la {other} aquí</button>
      </div>
      <SourceEditor key={variant} studyId={studyId} source={current} update={update} />
    </div>
  );
}
