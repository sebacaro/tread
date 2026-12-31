import Link from 'next/link';
import { connection } from 'next/server';
import { FolderActions, NewFolder } from '@/components/research/folders';
import { ImportResearchStudy } from '@/components/research/import-study';
import { ClearFilters, NewResearchStudy, ResearchList } from '@/components/research/study-list';
import { EmptyState, FIELD, FOCUS_RING, LINK, PAGE, QUIET, SECONDARY } from '@/components/research/ui';
import type { StudyStatus } from '@/lib/research/blocks';
import { listStudies } from '@/lib/research/service';
import { listFolders } from '@/lib/research/folders';
import { studyScope } from '@/lib/demo';
import { requirePageRole } from '@/lib/page-access';
import { canEdit } from '@/lib/roles';

export const instant = false;

const date = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const FILTERS = [['', 'Todos'], ['live', 'Publicados'], ['draft', 'Borradores'], ['stopped', 'Detenidos']] as const;

export default async function ResearchPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; folder?: string }> }) {
  await connection();
  const access = await requirePageRole('viewer');
  const editor = canEdit(access.role);
  // A guest sees the demo studies only, and no folders.
  const scope = studyScope(access);
  const [every, folders, query] = await Promise.all([listStudies(scope, { seeded: !!access.guest }), scope ? [] : listFolders(), searchParams]);
  const current = folders.find((folder) => folder.id === query.folder);
  // 'none' are the studies outside any folder; an unknown value shows everything.
  const folder = current?.id ?? (query.folder === 'none' && folders.length ? 'none' : '');
  const all = every.filter((study) => !folder || (folder === 'none' ? !study.folderId : study.folderId === folder));
  const status = FILTERS.some(([value]) => value === query.status) ? (query.status as StudyStatus | '') : '';
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  const matching = all.filter((study) => study.title.toLocaleLowerCase('es').includes(q.toLocaleLowerCase('es')));
  const shown = matching.filter((study) => !status || study.status === status);
  const href = (value: string, inside = folder) => {
    const params = new URLSearchParams({ ...(inside ? { folder: inside } : {}), ...(value ? { status: value } : {}), ...(q ? { q } : {}) }).toString();
    return params ? `/research?${params}` : '/research';
  };
  const count = (inside: string) => every.filter((study) => !inside || (inside === 'none' ? !study.folderId : study.folderId === inside)).length;

  return (
    <div className={`${PAGE} py-8 text-slate-900`}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Investigación</h1>
          <p className="mt-1 text-sm text-slate-600">Encuestas y pruebas de usabilidad con participantes.</p>
          {!editor && <p className="mt-1 text-sm text-slate-600">Tienes acceso de solo lectura: puedes ver resultados y exportarlos.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/research/access" className={QUIET}>Acceso MCP</Link>
          {every.length > 1 && <Link href="/research/compare" className={SECONDARY}>Comparar estudios</Link>}
          {editor && <ImportResearchStudy />}
          {editor && <NewResearchStudy />}
        </div>
      </header>

      <div className="mt-8 grid items-start gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
        {(folders.length > 0 || editor) && (
          <nav aria-label="Carpetas" className="min-w-0">
            <h2 className="mb-2 text-sm font-semibold text-slate-700">Carpetas</h2>
            <ul className="flex flex-wrap gap-1 lg:block lg:space-y-1">
              {[{ id: '', name: 'Todos los estudios' }, ...folders, ...(folders.length ? [{ id: 'none', name: 'Sin carpeta' }] : [])].map((item) => (
                <li key={item.id || 'all'} className="min-w-0 max-w-full">
                  <Link href={href(status, item.id)} aria-current={folder === item.id ? 'true' : undefined}
                    className={`flex min-h-9 items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-sm ${FOCUS_RING} ${folder === item.id ? 'bg-white font-semibold text-slate-900 ring-1 ring-slate-300' : 'text-slate-700 hover:bg-slate-200'}`}>
                    <span className="min-w-0 truncate">{item.name}</span>
                    <span className="text-slate-500 tabular-nums">{count(item.id)}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {editor && <NewFolder />}
          </nav>
        )}
        <div className={folders.length > 0 || editor ? 'min-w-0' : 'min-w-0 lg:col-span-2'}>
      {current && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-lg font-semibold break-words">{current.name}</h2>
          {editor && <FolderActions key={current.id} folder={current} studies={all.length} />}
        </div>
      )}
      {all.length === 0 ? (
        folder ? (
          <EmptyState title="Esta carpeta está vacía">
            <p>{editor ? 'Mueve un estudio aquí con el selector “Carpeta” de la lista.' : 'Todavía no hay estudios aquí.'}</p>
            <Link href="/research" className={LINK}>Ver todos los estudios</Link>
          </EmptyState>
        ) : (
          <EmptyState title="Todavía no hay estudios">
            <p>{editor
              ? 'Crea uno desde cero o parte de una plantilla. Después publicas, compartes el link y revisas las respuestas aquí.'
              : 'Cuando el equipo cree uno, lo verás aquí.'}</p>
          </EmptyState>
        )
      ) : (
        <>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <nav aria-label="Filtrar por estado" className="flex flex-wrap gap-1">
              {FILTERS.map(([value, label]) => (
                <Link key={value} href={href(value)} aria-current={status === value ? 'true' : undefined}
                  className={`rounded-full px-3 py-1.5 text-sm font-medium ${FOCUS_RING} ${status === value ? 'bg-zinc-900 text-white' : 'text-slate-700 hover:bg-slate-200'}`}>
                  {label} <span className="tabular-nums">{matching.filter((study) => !value || study.status === value).length}</span>
                </Link>
              ))}
            </nav>
            <form action="/research" role="search" className="flex items-end gap-2">
              {folder && <input type="hidden" name="folder" value={folder} />}
              {status && <input type="hidden" name="status" value={status} />}
              <input type="search" name="q" defaultValue={q} key={q} aria-label="Buscar por nombre" placeholder="Buscar por nombre…" className={`${FIELD} mt-0 min-w-0 flex-1 sm:w-64`} />
              <button type="submit" className={SECONDARY}>Buscar</button>
            </form>
          </div>
          {shown.length === 0 ? (
            <EmptyState title="Ningún estudio coincide">
              <p>Prueba con otro nombre o estado.</p>
              <ClearFilters />
            </EmptyState>
          ) : (
            <ResearchList editor={editor} folders={folders}
              studies={shown.map(({ updatedAt, blockCount, ...study }) => ({ ...study, blockCount, updated: date.format(updatedAt) }))} />
          )}
        </>
      )}
        </div>
      </div>
    </div>
  );
}
