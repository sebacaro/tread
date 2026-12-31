import Link from 'next/link';
import type { StudyStatus } from '@/lib/research/blocks';
import { LINK, PAGE, StatusBadge, StudyTabs } from './ui';

export function StudyHeader({ study, current, readOnly }: {
  readOnly?: boolean;
  study: { id: string; title: string; status: StudyStatus };
  current: Parameters<typeof StudyTabs>[0]['current'];
}) {
  return (
    <div className="border-b border-slate-200 bg-white print:hidden">
      <div className={`${PAGE} pt-5`}>
        <Link href="/research" className={`${LINK} text-sm`}>← Investigación</Link>
        <div className="mt-2 flex min-w-0 items-center gap-3">
          <h1 className="min-w-0 text-xl font-semibold tracking-tight break-words sm:text-2xl">{study.title}</h1>
          <StatusBadge status={study.status} />
        </div>
        <div className="mt-3"><StudyTabs id={study.id} current={current} readOnly={readOnly} /></div>
      </div>
    </div>
  );
}
