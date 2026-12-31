import { connection } from 'next/server';
import { listProjectsWithOwner } from '@/lib/projects';
import { NewStudyModal } from '@/components/new-study-modal';
import { PAGE } from '@/components/research/ui';
import { StudiesTable } from '@/components/studies-table';
import { projectScope } from '@/lib/demo';
import { requirePageRole } from '@/lib/page-access';
import { canEdit } from '@/lib/roles';

export const instant = false;

export default async function HomePage() {
  await connection();
  // Reading is for every role; the buttons that change something are for editors.
  const access = await requirePageRole('viewer');
  const editor = canEdit(access.role);
  const studies = await listProjectsWithOwner(projectScope(access), { seeded: !!access.guest });

  return (
    <div className={`${PAGE} py-8 text-slate-900`}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Tus estudios</h1>
          <p className="mt-1 text-sm text-slate-600">Prototipos con sus clics, grabaciones y actividades.</p>
          {!editor && <p className="mt-1 text-sm text-slate-600">Tienes acceso de solo lectura: puedes revisar resultados.</p>}
        </div>
        {editor && <NewStudyModal />}
      </header>

      <div className="mt-8">
        <StudiesTable
          editor={editor}
          studies={studies.map((s) => ({
            id: s.id,
            name: s.name,
            slug: s.slug,
            status: s.status,
            studyType: s.studyType,
            integration: s.integration,
            participantCount: s.participantCount,
            ownerEmail: s.ownerEmail,
          }))}
        />
      </div>
    </div>
  );
}
