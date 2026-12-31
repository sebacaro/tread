// Two studies side by side. Missions are not matched: each study has its own.
import { summarize, type StudyData } from '@/lib/research/results';

export function comparisonFigures(data: StudyData) {
  const summary = summarize(data, false);
  return {
    started: summary.started,
    completed: summary.completed,
    completionRate: summary.completionRate,
    averageSeconds: summary.averageSeconds,
    maus: summary.maus,
    missions: summary.blocks.flatMap(({ block, usability }) => usability ? [{ id: block.id, title: block.title, ...usability }] : []),
  };
}
