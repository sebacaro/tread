// Shared look of the Investigación screens: Tread's zinc/slate surfaces with one blue focus ring.
import Link from 'next/link';
import type { StudyStatus } from '@/lib/research/blocks';
import { STATUS_LABEL } from './shared';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const BASE = `inline-flex touch-manipulation items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
export const PRIMARY = `${BASE} min-h-10 bg-zinc-900 px-4 text-white hover:bg-zinc-700`;
export const SECONDARY = `${BASE} min-h-10 border border-slate-300 bg-white px-3 text-slate-800 hover:bg-slate-100`;
export const QUIET = `${BASE} min-h-9 px-2 text-slate-700 hover:bg-slate-200/70`;
export const QUIET_DANGER = `${BASE} min-h-9 px-2 text-rose-700 hover:bg-rose-50`;
export const DANGER = `${BASE} min-h-10 bg-rose-700 px-4 text-white hover:bg-rose-800`;
export const LINK = `rounded font-medium text-blue-700 underline-offset-4 hover:underline ${FOCUS}`;
export const FOCUS_RING = FOCUS;
export const FIELD = 'mt-1 block w-full rounded-lg border border-slate-400 bg-white px-3 py-2 text-base text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30 sm:text-sm';

/** Select nativo con chevron propio: el del navegador queda pegado al borde redondeado.
 *
 * [className] - Clases extra del select.
 * Resto de props - Atributos del select, incluidas las opciones.
 *
 * Retorna el select y la flecha, alineada dentro del campo. */
export function FieldSelect({ className = '', ...props }: React.ComponentProps<'select'>) {
  return (
    <span className="relative mt-1 block">
      <select {...props} className={`${FIELD} mt-0! appearance-none pr-9! ${className}`} />
      <svg aria-hidden viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75"
        className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-slate-500">
        <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
export const PANEL = 'rounded-xl border border-slate-200 bg-white';
export const PAGE = 'mx-auto w-full max-w-7xl px-4 sm:px-8';
export const PANEL_HEADER = 'flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5';
export const PANEL_TITLE = 'font-semibold text-slate-900';
/** Segmented filters: links or toggle buttons. */
export const pill = (active: boolean) =>
  `inline-flex min-h-9 touch-manipulation items-center rounded-full px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS} ${active ? 'bg-zinc-900 text-white' : 'text-slate-700 hover:bg-slate-200'}`;

const TONE = {
  neutral: ['bg-slate-100 text-slate-700', 'bg-slate-500'],
  success: ['bg-emerald-50 text-emerald-800', 'bg-emerald-600'],
  danger: ['bg-rose-50 text-rose-800', 'bg-rose-600'],
  warning: ['bg-amber-50 text-amber-900', 'bg-amber-600'],
  info: ['bg-blue-50 text-blue-800', 'bg-blue-600'],
};

export function Badge({ tone = 'neutral', children }: { tone?: keyof typeof TONE; children: React.ReactNode }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 justify-self-start rounded-full px-2.5 py-1 text-xs font-medium ${TONE[tone][0]}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${TONE[tone][1]}`} />
      {children}
    </span>
  );
}

const STATUS_TONE: Record<StudyStatus, keyof typeof TONE> = { draft: 'neutral', live: 'success', stopped: 'danger' };

export function StatusBadge({ status }: { status: StudyStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

export function EmptyState({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      <div className="mx-auto mt-2 flex max-w-md flex-col items-center gap-4 text-sm text-pretty text-slate-600">{children}</div>
    </div>
  );
}

/** Header of the views of one study. */
export function StudyTabs({ id, current, readOnly }: { id: string; current: 'edit' | 'settings' | 'results' | 'report'; readOnly?: boolean }) {
  return (
    <nav aria-label="Vistas del estudio" className="-mb-px flex flex-wrap gap-x-5 text-sm print:hidden">
      {([['edit', readOnly ? 'Contenido' : 'Editar', `/research/${id}`], ['settings', 'Ajustes', `/research/${id}/settings`],
        ['results', 'Resultados', `/research/${id}/results`], ['report', 'Reporte', readOnly ? `/research/${id}/report/preview` : `/research/${id}/report`]] as const)
        .filter(([key]) => !readOnly || key !== 'settings').map(([key, label, href]) => (
        <Link key={key} href={href} aria-current={current === key ? 'page' : undefined}
          className={`border-b-2 px-1 py-2 font-medium ${FOCUS} ${current === key ? 'border-blue-600 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
