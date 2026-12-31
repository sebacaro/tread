// Results as data, for the MCP server. The same numbers the results screen shows.
import { BLOCK_LABELS } from '@/lib/research/blocks';
import { answerText, participants, resultBlocks, summarize, type StudyData } from '@/lib/research/results';
import { ResearchError } from '@/lib/research/errors';

export const VIEWS = ['summary', 'usability', 'block', 'paths', 'sankey', 'responses'] as const;
export type View = (typeof VIEWS)[number];
export const PAGE_SIZE = 50;

type Options = { includeTest: boolean; blockId?: string; cursor: number; raw: boolean };

export function readResults(data: StudyData & { study: { id: string; title: string; status: string } }, view: View, options: Options) {
  const { includeTest } = options;
  const study = { id: data.study.id, title: data.study.title, status: data.study.status };
  if (view === 'responses') {
    const list = participants(data, includeTest);
    const blocks = resultBlocks(data.versions);
    const end = options.cursor + PAGE_SIZE;
    return {
      study, total: list.length, next_cursor: end < list.length ? String(end) : null,
      items: list.slice(options.cursor, end).map((session) => ({
        number: session.number, sessionId: session.id, version: session.version, outcome: session.outcome,
        isTest: session.isTest, startedAt: session.startedAt, finishedAt: session.finishedAt,
        ...(options.raw ? {
          answers: blocks.flatMap((block) => {
            const response = data.responses.find((row) => row.sessionId === session.id && row.blockId === block.id);
            if (!response) return [];
            // Labels of the version this participant saw.
            const own = data.versions.find((version) => version.version === session.version)
              ?.snapshot.blocks.find((candidate) => candidate.id === block.id) ?? block;
            return [{
              blockId: block.id, type: block.type, title: own.title, status: response.status,
              text: answerText(own, response), value: response.value, durationMs: response.durationMs,
            }];
          }),
        } : {}),
      })),
    };
  }

  const summary = summarize(data, includeTest);
  if (view === 'summary') {
    const { blocks, ...totals } = summary;
    return {
      study, ...totals,
      blocks: blocks.map(({ block, answered, skipped }) => ({
        blockId: block.id, type: block.type, label: BLOCK_LABELS[block.type], title: block.title, answered, skipped,
      })),
    };
  }
  if (view === 'usability') {
    return {
      study, maus: summary.maus,
      missions: summary.blocks.flatMap(({ block, usability }) => usability ? [{ blockId: block.id, title: block.title, ...usability }] : []),
    };
  }

  const result = summary.blocks.find((candidate) => candidate.block.id === options.blockId);
  if (!result) throw new ResearchError('block_not_found', 404);
  const { block, ...metrics } = result;
  const head = { study, blockId: block.id, type: block.type, title: block.title };
  if (view === 'block') return { ...head, ...metrics };
  if (!result.tasks) throw new ResearchError('no_prototype_paths', 422);
  if (view === 'paths') return { ...head, groups: result.tasks.map(({ variant, attempts, paths }) => ({ variant, attempts, paths })) };
  return {
    ...head,
    groups: result.tasks.map(({ variant, flows }) => ({
      variant,
      nodes: [...new Set(flows.flatMap((flow) => [flow.from, flow.to]))].map((id) => ({ id })),
      links: flows.map((flow) => ({ source: flow.from, target: flow.to, value: flow.count })),
    })),
  };
}
