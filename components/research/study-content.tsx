// What a viewer sees instead of the builder: the study as it is written, without controls.
import type { PrototypeProject } from './builder';
import { Preview } from './preview';
import { StudyHeader } from './study-header';
import { PAGE, PANEL } from './ui';
import { BLOCK_LABELS, publicBlocks, type Block, type StudyStatus } from '@/lib/research/blocks';
import type { Look } from '@/lib/research/settings';

export function StudyContent({ study, projects }: {
  study: { id: string; title: string; status: StudyStatus; shareSlug: string; blocks: Block[]; look: Look };
  projects: PrototypeProject[];
}) {
  const blocks = study.blocks.map((block) => block.config.projectId
    ? { ...block, config: { ...block.config, url: projects.find((project) => project.id === block.config.projectId)?.prototypeUrl ?? undefined } }
    : block);
  return (
    <div className="text-slate-900">
      <StudyHeader study={study} current="edit" readOnly />
      <div className={`${PAGE} space-y-4 py-6`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600">Solo lectura. Para cambiar este estudio necesitas el rol de Editor o Propietario.</p>
          <Preview study={{ title: study.title, blocks: publicBlocks(blocks), look: study.look }} />
        </div>
        {study.status !== 'draft' && (
          <p className={`${PANEL} px-4 py-3 text-sm text-slate-700`}>
            Link público <code translate="no" className="rounded bg-slate-100 px-2 py-1 break-all">/s/{study.shareSlug}</code>
          </p>
        )}
        <ol className={`${PANEL} divide-y divide-slate-200`}>
          {study.blocks.map((block, index) => (
            <li key={block.id} className="flex gap-3 px-4 py-3 sm:px-5">
              <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-xs font-semibold tabular-nums">{index + 1}</span>
              <div className="min-w-0">
                <p className="font-medium break-words">{block.title || 'Sin título'}</p>
                <p className="text-xs text-slate-600">{BLOCK_LABELS[block.type]}{block.required ? ' · obligatorio' : ''}</p>
                {block.description && <p className="mt-1 text-sm whitespace-pre-wrap break-words text-slate-700">{block.description}</p>}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
