// The report of a study: what is saved about it and what a public link may show.
import { z } from 'zod';
import type { Block } from '@/lib/research/blocks';
import { describeFilters, filtersSchema } from '@/lib/research/filters';
import { resultBlocks, summarize, type StudyData } from '@/lib/research/results';

export const MAX_NOTE = 5000;
export const reportConfigSchema = z.object({
  /** Blocks left out. Anything added to the study later is in the report until excluded. */
  hidden: z.array(z.uuid()).max(200),
  notes: z.record(z.uuid(), z.string().max(MAX_NOTE)),
  filters: filtersSchema,
}).strict();
export type ReportConfig = z.infer<typeof reportConfigSchema>;
export const emptyReport = (): ReportConfig => ({ hidden: [], notes: {}, filters: {} });

type Result = ReturnType<typeof summarize>['blocks'][number];
const OWN_CATEGORIES = 'Categorías propias';

/** Only what the report draws: no correct answers, links, descriptions or internal ids. */
function publicBlock({ id, type, title, required, config }: Block): Block {
  const { min, max, image, imageAlt, seconds, question } = config;
  return { id, type, title, required, description: '', config: { min, max, image, imageAlt, seconds, question } };
}

/**
 * An allow list, field by field: a public link shows totals, never what somebody typed nor whose
 * answer it was. A new field of the results stays out until it is added here.
 */
function publicResult(result: Result): Result {
  const { block, clicks, cards } = result;
  return {
    block: publicBlock(block),
    answered: result.answered,
    skipped: result.skipped,
    averageDurationMs: result.averageDurationMs,
    // The average of one typed number is that number.
    mean: block.type === 'simple_input' ? null : result.mean,
    distribution: result.distribution,
    counts: result.counts,
    ranking: result.ranking,
    matrix: result.matrix,
    texts: [],
    confirmed: result.confirmed,
    tasks: result.tasks,
    usability: result.usability,
    tree: result.tree,
    clicks: clicks && { ...clicks, maps: clicks.maps.map((map) => ({ ...map, points: map.points.map((point) => ({ ...point, sessionId: '' })) })) },
    // Names of categories are typed by participants.
    cards: cards && {
      ...cards,
      named: [],
      placements: cards.placements.map((card) => {
        const own = card.groups.filter((group) => group.custom).reduce((total, group) => total + group.count, 0);
        return { ...card, groups: [...card.groups.filter((group) => !group.custom), ...(own ? [{ label: OWN_CATEGORIES, count: own, custom: true }] : [])] };
      }),
    },
  };
}

/** Test sessions never reach a report. */
export function buildReport(title: string, data: StudyData, config: ReportConfig) {
  const summary = summarize(data, false, config.filters);
  const hidden = new Set(config.hidden);
  return {
    title,
    filters: describeFilters(config.filters, resultBlocks(data.versions)),
    summary: {
      started: summary.started, completed: summary.completed, screenedOut: summary.screenedOut,
      completionRate: summary.completionRate, averageSeconds: summary.averageSeconds, maus: summary.maus,
    },
    blocks: summary.blocks.filter((result) => !hidden.has(result.block.id))
      .map((result) => ({ result: publicResult(result), note: config.notes[result.block.id]?.trim() ?? '' })),
  };
}
export type Report = ReturnType<typeof buildReport>;
