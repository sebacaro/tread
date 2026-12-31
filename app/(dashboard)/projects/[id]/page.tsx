import { StudyTaskEditor } from '@/components/study-task-editor';
import { HeatmapTestToggle } from '@/components/heatmap-test-toggle';
import { ReplayToggle } from '@/components/replay-toggle';
import { getReplayUsage } from '@/lib/replay';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { requirePageRole, requireProjectScope } from '@/lib/page-access';
import { canEdit } from '@/lib/roles';
import { getClickPoints, getProjectDetail, getProjectScreens, getRecentSessions, getScreenMetrics } from '@/lib/project-detail';
import { SessionHeatmap } from '@/components/session-heatmap';
import { RecentSessionsTable } from '@/components/recent-sessions-table';
import { KpiCards } from '@/components/kpi-cards';
import { TaskFlowPanel } from '@/components/task-flow-panel';
import { Badge, LINK, PAGE, PANEL, PANEL_HEADER, PANEL_TITLE, pill } from '@/components/research/ui';
import { computeFlow, getTaskSteps } from '@/lib/task-steps';
import { projectFilterHref, type ProjectSearchParams } from '@/lib/project-filters';

export const instant = false;

export default async function ProjectDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<ProjectSearchParams>;
}) {
  await connection();
  const access = await requirePageRole('viewer');
  const editor = canEdit(access.role);
  const { id } = await params;
  requireProjectScope(access, id);
  const query = await searchParams;
  const includeTests = editor && query.pruebas === '1';
  const withReplay = query.withReplay === '1';
  const protocolVersion = typeof query.protocolVersion === 'string' && /^[0-9]+$/.test(query.protocolVersion) ? Number(query.protocolVersion) : undefined;
  // The guest sees only the sessions the demo seed made, never a real visitor's.
  const seeded = { seeded: !!access.guest };
  const project = await getProjectDetail(id, seeded);
  if (!project) notFound();
  const hasTasks = !!project.taskProtocol?.tasks.length;
  const heatmapVersion = protocolVersion ?? (hasTasks ? project.taskProtocol!.version : 0);

  const [points, sessions, taskSteps, screens, flow, screenMetrics, replayUsage] = await Promise.all([
    getClickPoints(project.id, heatmapVersion, includeTests, seeded),
    getRecentSessions(project.id, 50, withReplay, seeded),
    access.guest ? [] : getTaskSteps(project.id),
    access.guest ? [] : getProjectScreens(project.id),
    // The guest only reads: the lazy flow classification is not stored for it.
    computeFlow(project.id, { persist: !access.guest, ...seeded }),
    getScreenMetrics(project.id, heatmapVersion, seeded),
    getReplayUsage(),
  ]);

  // The install-wide total covers other studies, so a guest sees only this one.
  const usage = [
    { label: 'Este estudio', used: project.replayBytesUsed / 1048576, cap: project.replayStorageCapMb },
    ...(access.guest ? [] : [{ label: 'Todos los estudios', used: replayUsage.totalBytes / 1048576, cap: replayUsage.capBytes / 1048576 }]),
  ];

  return (
    <div className="text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className={`${PAGE} py-5`}>
          <Link href="/" className={`${LINK} text-sm`}>← Inicio</Link>
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-3">
            <h1 className="min-w-0 text-xl font-semibold tracking-tight break-words sm:text-2xl">{project.name}</h1>
            <Badge tone="info">{project.studyType === 'task' ? 'Prueba con tareas' : 'Prueba de primer clic'}</Badge>
          </div>
        </div>
      </header>
      <div className={`${PAGE} space-y-6 py-6`}>
        {project.studyType === 'task' && (editor
          ? <StudyTaskEditor projectId={project.id} protocol={project.taskProtocol} prototypeUrl={project.prototypeUrl} searchParams={query} />
          : !!project.taskProtocol?.tasks.length && (
            <section aria-labelledby="tasks-heading" className={PANEL}>
              <div className={PANEL_HEADER}><h2 id="tasks-heading" className={PANEL_TITLE}>Actividades · versión {project.taskProtocol.version}</h2></div>
              <ol className="list-inside list-decimal space-y-1 p-4 text-sm text-slate-700 sm:px-5">
                {project.taskProtocol.tasks.map((task) => <li key={task.id}>{task.title}</li>)}
              </ol>
            </section>
          ))}
        <KpiCards projectId={project.id} protocolVersion={protocolVersion} includeTests={includeTests} editor={editor} readOnly={access.guest} seeded={access.guest} searchParams={query} />
        <section aria-labelledby="replay-usage-heading" className={PANEL}>
          <div className={PANEL_HEADER}><h2 id="replay-usage-heading" className={PANEL_TITLE}>Almacenamiento de grabaciones</h2></div>
          {editor && project.studyType === 'task' && <ReplayToggle projectId={project.id} enabled={project.replayEnabled} status={project.status} />}
          <div className="grid gap-4 p-4 sm:grid-cols-2 sm:gap-8 sm:px-5">
            {usage.map((item) => (
              <div key={item.label}>
                <p className="flex flex-wrap justify-between gap-x-3 text-sm text-slate-600">
                  <span className="font-medium text-slate-800">{item.label}</span>
                  <span className="tabular-nums">{item.used.toFixed(1)} de {item.cap.toFixed(0)} MiB</span>
                </p>
                <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200">
                  <div className={`h-full rounded-full ${item.used >= item.cap * 0.8 ? 'bg-amber-600' : 'bg-blue-600'}`} style={{ width: `${Math.min(100, item.cap ? item.used / item.cap * 100 : 0)}%` }} />
                </div>
              </div>
            ))}
          </div>
          {usage.some((item) => item.used >= item.cap * 0.8) && (
            <p role="status" className="mx-4 mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 sm:mx-5">
              El almacenamiento de grabaciones superó el 80% de su cuota. Al alcanzar el límite se detendrán las nuevas grabaciones; el estudio seguirá funcionando.
            </p>
          )}
        </section>
        <section aria-labelledby="heatmap-heading" className={`${PANEL} overflow-hidden`}>
          <div className={PANEL_HEADER}><h2 id="heatmap-heading" className={PANEL_TITLE}>Mapa de calor de clics{heatmapVersion > 0 ? ` · versión ${heatmapVersion}` : hasTasks ? ' · sesiones sin actividades' : ''}</h2></div>
          {editor && <HeatmapTestToggle enabled={includeTests} />}
          <SessionHeatmap
            key={`${heatmapVersion}/${includeTests}`}
            includeTests={includeTests}
            version={heatmapVersion}
            screenshotUrl={project.screenshotUrl}
            points={points}
            projectId={project.id}
            screenshots={screens}
            screenMetrics={screenMetrics}
          />
        </section>
        <section aria-labelledby="sessions-heading" className={`${PANEL} overflow-hidden`}>
          <div className={PANEL_HEADER}>
            <h2 id="sessions-heading" className={PANEL_TITLE}>Sesiones recientes</h2>
            <nav aria-label="Filtrar sesiones" className="flex flex-wrap gap-1">
              <Link href={projectFilterHref(id, query, 'withReplay', null)} aria-current={!withReplay ? 'page' : undefined} className={pill(!withReplay)}>Todas</Link>
              <Link href={projectFilterHref(id, query, 'withReplay', '1')} aria-current={withReplay ? 'page' : undefined} className={pill(withReplay)}>Con grabación</Link>
            </nav>
          </div>
          <RecentSessionsTable sessions={sessions} />
        </section>
        {!project.taskProtocol?.tasks.length && <TaskFlowPanel projectId={project.id} initialSteps={taskSteps} initialFlow={flow} editor={editor} />}
      </div>
    </div>
  );
}
