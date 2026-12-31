'use client';

// Builder fields of first click, five second, tree test and card sort.
import { useRef, useState } from 'react';
import { MAX_NODES, MAX_ZONES, newNode, type Block, type TreeNode, type Zone } from '@/lib/research/blocks';
import { api } from './shared';
import { FIELD, FOCUS_RING, QUIET, SECONDARY } from './ui';

const LABEL = 'block text-sm font-medium text-slate-800';
export type Configure = (patch: Block['config'] | ((config: Block['config']) => Block['config'])) => void;

/** Stores an image of this study and returns the name blocks reference it by. */
export async function uploadImage(studyId: string, file: File) {
  const form = new FormData();
  form.set('image', file);
  return (await api<{ image: string }>(`/api/research/studies/${studyId}/images`, 'POST', form)).image;
}

export const FILE_INPUT = `mt-1 block w-full text-sm text-slate-700 file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:text-sm file:font-medium ${FOCUS_RING}`;
export const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/gif';

export function ImageUpload({ studyId, block, configure }: { studyId: string; block: Block; configure: Configure }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { image, imageAlt } = block.config;

  async function upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const uploaded = await uploadImage(studyId, file);
      // Zones belong to the picture they were drawn on.
      configure({ image: uploaded, ...(block.type === 'first_click' ? { zones: [] } : {}) });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      input.value = '';
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <label className={LABEL}>
        {image ? 'Reemplazar imagen' : 'Imagen'}
        <input type="file" accept={IMAGE_TYPES} disabled={busy} onChange={(event) => void upload(event.currentTarget)} className={FILE_INPUT} />
        <span className="mt-1 block font-normal text-slate-600">
          PNG, JPEG, WebP o GIF, hasta 4 MB. Quien tenga el link puede verla mientras el estudio esté publicado: usa datos ficticios.
        </span>
      </label>
      <p aria-live="polite" className="text-sm text-slate-600">{busy ? 'Subiendo…' : ''}</p>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {image && (
        <label className={LABEL}>
          Texto alternativo <span className="font-normal text-slate-600">(para lectores de pantalla)</span>
          <input value={imageAlt ?? ''} maxLength={500} autoComplete="off" onChange={(event) => configure({ imageAlt: event.target.value })} className={FIELD} />
        </label>
      )}
      {image && block.type === 'five_second' && (
        <img src={`/api/research/images/${image}`} alt={imageAlt || 'Imagen del test'} className="max-h-72 w-auto max-w-full rounded-lg border border-slate-300" />
      )}
    </div>
  );
}

const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;

export type Rect = { id: string; x: number; y: number; w: number; h: number };

/** Draw with a pointer, or add one and type its numbers: both edit the same rectangles. */
export function RectEditor<T extends Rect>({ image, alt, rects, max, onChange, create, fields }: {
  image: string; alt: string; rects: T[]; max: number; onChange: (rects: T[]) => void;
  create: (rect: Rect) => T;
  /** What this kind of rectangle has besides its position, such as a name or a destination. */
  fields: (rect: T, index: number, update: (patch: Partial<T>) => void) => React.ReactNode;
}) {
  const [draft, setDraft] = useState<Rect | null>(null);
  const origin = useRef<{ x: number; y: number; id: string } | null>(null);
  const update = (id: string, patch: Partial<T>) => onChange(rects.map((rect) => rect.id === id ? { ...rect, ...patch } : rect));
  const full = rects.length >= max;

  function point(event: React.PointerEvent) {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: round((event.clientX - box.left) / box.width), y: round((event.clientY - box.top) / box.height) };
  }
  function rectangle(event: React.PointerEvent): Rect {
    const from = origin.current!;
    const to = point(event);
    return { id: from.id, x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: round(Math.abs(to.x - from.x)), h: round(Math.abs(to.y - from.y)) };
  }
  const drawn: Rect[] = draft ? [...rects, draft] : rects;

  return (
    <>
      <div className="relative w-fit max-w-full touch-none cursor-crosshair select-none"
        onPointerDown={(event) => {
          if (full || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          origin.current = { ...point(event), id: crypto.randomUUID() };
        }}
        onPointerMove={(event) => { if (origin.current) setDraft(rectangle(event)); }}
        onPointerCancel={() => { origin.current = null; setDraft(null); }}
        onPointerUp={(event) => {
          if (!origin.current) return;
          const rect = rectangle(event);
          origin.current = null;
          setDraft(null);
          // A plain tap is not a zone.
          if (rect.w > 0.01 && rect.h > 0.01) onChange([...rects, create(rect)]);
        }}>
        <img src={`/api/research/images/${image}`} alt={alt} draggable={false} className="block h-auto max-h-[40rem] w-auto max-w-full rounded-lg border border-slate-300" />
        {drawn.map((rect, index) => (
          <span key={rect.id} aria-hidden style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
            className="pointer-events-none absolute border-2 border-blue-700 bg-blue-600/20">
            <span className="absolute top-0 left-0 bg-blue-700 px-1.5 text-xs font-semibold text-white">{index + 1}</span>
          </span>
        ))}
      </div>
      <ol className="space-y-2">
        {rects.map((rect, index) => (
          <li key={rect.id} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center gap-2">
              <span className="w-5 text-sm font-semibold text-slate-700">{index + 1}</span>
              {fields(rect, index, (patch) => update(rect.id, patch))}
              <button type="button" aria-label={`Quitar zona ${index + 1}`} onClick={() => onChange(rects.filter((item) => item.id !== rect.id))} className={`${QUIET} text-rose-700`}>✕</button>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {([['x', 'Izq. %'], ['y', 'Arriba %'], ['w', 'Ancho %'], ['h', 'Alto %']] as const).map(([key, label]) => (
                <label key={key} className="text-xs font-medium text-slate-600">
                  {label}
                  <input type="number" inputMode="decimal" min={0} max={100} step="any" value={Math.round(rect[key] * 1000) / 10}
                    onChange={(event) => { if (Number.isFinite(event.target.valueAsNumber)) update(rect.id, { [key]: round(event.target.valueAsNumber / 100) } as Partial<T>); }}
                    className={`${FIELD} px-2`} />
                </label>
              ))}
            </div>
          </li>
        ))}
      </ol>
      <button type="button" disabled={full} className={SECONDARY}
        onClick={() => onChange([...rects, create({ id: crypto.randomUUID(), x: 0.4, y: 0.45, w: 0.2, h: 0.1 })])}>
        Agregar zona
      </button>
    </>
  );
}

export function ZoneEditor({ block, configure }: { block: Block; configure: Configure }) {
  const { image, imageAlt, zones = [] } = block.config;
  if (!image) return null;
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-slate-800">Zonas correctas</legend>
      <p className="text-sm text-slate-600">Arrastra sobre la imagen para marcar una zona. Los participantes no las ven.</p>
      <RectEditor<Zone> image={image} alt={imageAlt || 'Imagen de la tarea'} rects={zones} max={MAX_ZONES}
        onChange={(next) => configure({ zones: next })} create={(rect) => ({ ...rect, label: '' })}
        fields={(zone, index, update) => (
          <input aria-label={`Nombre de la zona ${index + 1}`} value={zone.label} maxLength={100} autoComplete="off" placeholder="Nombre, ej.: Botón pagar…"
            onChange={(event) => update({ label: event.target.value })} className={`${FIELD} mt-0 min-w-0 flex-1`} />
        )} />
    </fieldset>
  );
}

export function TreeEditor({ block, configure }: { block: Block; configure: Configure }) {
  const nodes = block.config.nodes ?? [];
  const full = nodes.length >= MAX_NODES;
  const added = useRef<string | null>(null);
  const save = (next: TreeNode[]) => configure({ nodes: next });
  const update = (id: string, patch: Partial<TreeNode>) => save(nodes.map((node) => node.id === id ? { ...node, ...patch } : node));
  const add = (parent?: string) => {
    const node = newNode(parent);
    added.current = node.id;
    save([...nodes, node]);
  };
  function remove(id: string) {
    const gone = new Set([id]);
    for (let size = 0; size !== gone.size;) {
      size = gone.size;
      for (const node of nodes) if (node.parent && gone.has(node.parent)) gone.add(node.id);
    }
    save(nodes.filter((node) => !gone.has(node.id)));
  }
  /** Swaps with the previous or next sibling; the whole branch moves with it. */
  function move(node: TreeNode, sibling: TreeNode) {
    save(nodes.map((item) => item.id === node.id ? sibling : item.id === sibling.id ? node : item));
  }

  function branch(parent: string | undefined, depth: number): React.ReactNode {
    const siblings = nodes.filter((node) => node.parent === parent);
    return (
      <ul className={depth ? 'mt-2 ml-2 space-y-2 border-l-2 border-slate-200 pl-3' : 'space-y-2'}>
        {siblings.map((node, index) => {
          const name = node.label || `opción ${index + 1}`;
          return (
            <li key={node.id}>
              <input aria-label={`Texto de la opción ${index + 1}, nivel ${depth + 1}`} value={node.label} maxLength={200} autoComplete="off" placeholder="Nombre de la opción…"
                ref={(element) => { if (element && added.current === node.id) { added.current = null; element.focus(); } }}
                onChange={(event) => update(node.id, { label: event.target.value })} className={`${FIELD} mt-0`} />
              <div className="mt-1 flex flex-wrap items-center gap-x-1">
                <label className="mr-auto flex min-h-9 cursor-pointer items-center gap-2 text-sm text-slate-800">
                  <input type="checkbox" checked={node.correct === true} onChange={(event) => update(node.id, { correct: event.target.checked || undefined })} className={`h-4 w-4 accent-emerald-700 ${FOCUS_RING}`} />
                  Correcta
                </label>
                <button type="button" disabled={full} onClick={() => add(node.id)} aria-label={`Agregar subopción en ${name}`} className={QUIET}>+ Subopción</button>
                <button type="button" disabled={index === 0} onClick={() => move(node, siblings[index - 1])} aria-label={`Subir ${name}`} className={QUIET}>↑</button>
                <button type="button" disabled={index === siblings.length - 1} onClick={() => move(node, siblings[index + 1])} aria-label={`Bajar ${name}`} className={QUIET}>↓</button>
                <button type="button" onClick={() => remove(node.id)} aria-label={`Quitar ${name} y sus subopciones`} className={`${QUIET} text-rose-700`}>✕</button>
              </div>
              {nodes.some((item) => item.parent === node.id) && branch(node.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-slate-800">Árbol de navegación</legend>
      <p className="text-sm text-slate-600">El título del bloque es la tarea. Marca las opciones que la resuelven; los participantes no ven cuáles son.</p>
      {branch(undefined, 0)}
      <button type="button" disabled={full} onClick={() => add()} className={SECONDARY}>Agregar opción principal</button>
    </fieldset>
  );
}
