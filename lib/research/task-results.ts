// Results of prototype tasks: what each participant did and how it adds up per screen and path.
import { variantBlock, type AnswerValue, type Block } from '@/lib/research/blocks';
import { gradePath, replay, TASK_OUTCOMES, VARIANT_IDS, type Hotspot, type Run, type TaskClick, type TaskOutcome, type VariantId } from '@/lib/research/tasks';

export type TaskRow = {
  sessionId: string; blockId: string; variant: VariantId | null; clicks: TaskClick[]; createdAt: Date; updatedAt: Date;
};
type Response = { status: 'completed' | 'skipped'; value: AnswerValue | null; durationMs: number | null };

/** Silence after which an unanswered task counts as left. */
export const LEFT_AFTER_MS = 30 * 60 * 1000;

/** 'explored' finished a task without goal; 'open' may still be doing it. */
export type AttemptOutcome = TaskOutcome | 'explored' | 'open';
export const ATTEMPT_LABELS: Record<AttemptOutcome, string> = { ...TASK_OUTCOMES, explored: 'Terminó', open: 'En curso' };

export type Attempt = {
  sessionId: string;
  /** The block of the version this person saw, already turned into their variant. */
  block: Block;
  variant: VariantId | undefined;
  outcome: AttemptOutcome;
  /** Null for an external prototype. */
  run: Run | null;
  ms: number | null;
};

export function taskAttempt(sessionId: string, own: Block, response: Response | undefined, task: TaskRow | undefined, now = Date.now()): Attempt | null {
  if (!response && !task) return null;
  const variant = response?.value?.variant ?? task?.variant ?? undefined;
  const block = variantBlock(own, variant);
  const clicks = response?.value?.clicks ?? task?.clicks ?? [];
  const run = block.config.screens ? replay(block.config, clicks) : null;
  const done = response?.status === 'completed' && !response.value?.gaveUp;
  const outcome: AttemptOutcome = done ? (run && gradePath(block.config.goal, run.path)) || 'explored'
    : !response && task && now - task.updatedAt.getTime() < LEFT_AFTER_MS ? 'open' : 'abandoned';
  return { sessionId, block, variant, outcome, run, ms: response ? response.durationMs : clicks.at(-1)?.t ?? null };
}

const screenName = (block: Block, id: string) => block.config.screens?.find((screen) => screen.id === id)?.name || 'Sin nombre';
export const pathNames = (attempt: Attempt) => attempt.run?.path.map((id) => screenName(attempt.block, id)).join(' → ') ?? '';
export const misses = (run: Run | null) => run?.clicks.filter((click) => !click.hit).length ?? 0;
const plural = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

export function attemptText(attempt: Attempt) {
  const prefix = attempt.variant ? `Variante ${attempt.variant} · ` : '';
  const { run, outcome } = attempt;
  if (!run) return `${prefix}${outcome === 'explored' ? 'Finalización confirmada' : ATTEMPT_LABELS[outcome]}`;
  const clicks = `${plural(run.clicks.length, 'clic', 'clics')} (${misses(run)} fuera de las zonas)`;
  return `${prefix}${ATTEMPT_LABELS[outcome]} · ${pathNames(attempt)} · ${clicks}`;
}

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export type ScreenResult = {
  key: string; name: string; image: string; alt: string; hotspots: Hotspot[];
  /** True for the newest definition of the screen's image. */
  current: boolean;
  visitors: number; clicks: number; misses: number; abandonedHere: number;
  points: { x: number; y: number; correct: boolean }[];
};

/** A screen whose image was replaced is listed apart: old points would land in the wrong place. */
function screensOf(attempts: Attempt[], latest: Block) {
  const results = new Map<string, ScreenResult>();
  const resultOf = (block: Block, id: string, current: boolean) => {
    const screen = block.config.screens!.find((item) => item.id === id)!;
    const key = `${screen.id}:${screen.image}`;
    let result = results.get(key);
    if (!result) {
      result = { key, name: screen.name || 'Sin nombre', image: screen.image, alt: screen.imageAlt ?? '', hotspots: screen.hotspots.filter((spot) => spot.target), current, visitors: 0, clicks: 0, misses: 0, abandonedHere: 0, points: [] };
      results.set(key, result);
    }
    return result;
  };
  // Every current screen is listed, visited or not, in the order of the builder.
  for (const screen of latest.config.screens ?? []) resultOf(latest, screen.id, true);
  for (const { block, run, outcome } of attempts) {
    if (!run) continue;
    for (const id of new Set(run.path)) resultOf(block, id, false).visitors += 1;
    for (const click of run.clicks) {
      const result = resultOf(block, click.s, false);
      result.clicks += 1;
      if (!click.hit) result.misses += 1;
      result.points.push({ x: click.x, y: click.y, correct: click.hit });
    }
    if (outcome === 'abandoned') resultOf(block, run.screen.id, false).abandonedHere += 1;
  }
  return [...results.values()].filter((result) => result.current || result.visitors);
}

export type TaskGroup = {
  variant: VariantId | null;
  hasGoal: boolean;
  /** Finished one way or another; those still in progress are apart. */
  attempts: number;
  open: number;
  outcomes: Record<TaskOutcome | 'explored', number>;
  /** Null without goal or without attempts. */
  successRate: number | null;
  medianMs: number | null;
  medianClicks: number | null;
  missRate: number | null;
  screens: ScreenResult[];
  paths: { label: string; count: number; outcome: AttemptOutcome; averageMs: number | null; missRate: number }[];
  /** Times people went from one screen to another, going back included. */
  flows: { from: string; to: string; count: number }[];
};

function groupOf(variant: VariantId | null, all: Attempt[], latest: Block): TaskGroup {
  const attempts = all.filter((attempt) => attempt.outcome !== 'open');
  const outcomes = { direct: 0, indirect: 0, unfinished: 0, abandoned: 0, explored: 0 };
  for (const attempt of attempts) outcomes[attempt.outcome as keyof typeof outcomes] += 1;
  const hasGoal = !!latest.config.goal;
  // Time of the successful ones; without a goal, of whoever finished.
  const timed = attempts.filter((attempt) => hasGoal ? attempt.outcome === 'direct' || attempt.outcome === 'indirect' : attempt.outcome === 'explored');
  const runs = attempts.flatMap((attempt) => attempt.run ?? []);
  const totalClicks = runs.reduce((total, run) => total + run.clicks.length, 0);
  const paths = new Map<string, { label: string; outcome: AttemptOutcome; all: Attempt[] }>();
  const flows = new Map<string, { from: string; to: string; count: number }>();
  for (const attempt of attempts) {
    if (!attempt.run) continue;
    const walked = attempt.run.path;
    const key = `${attempt.outcome}:${walked.join('>')}`;
    const path = paths.get(key) ?? { label: pathNames(attempt), outcome: attempt.outcome, all: [] };
    path.all.push(attempt);
    paths.set(key, path);
    for (let step = 1; step < walked.length; step++) {
      const from = screenName(attempt.block, walked[step - 1]);
      const to = screenName(attempt.block, walked[step]);
      const flow = flows.get(`${walked[step - 1]}>${walked[step]}`) ?? { from, to, count: 0 };
      flow.count += 1;
      flows.set(`${walked[step - 1]}>${walked[step]}`, flow);
    }
  }
  const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  return {
    variant,
    hasGoal,
    attempts: attempts.length,
    open: all.length - attempts.length,
    outcomes,
    successRate: hasGoal && attempts.length ? (outcomes.direct + outcomes.indirect) / attempts.length : null,
    medianMs: median(timed.flatMap((attempt) => attempt.ms ?? [])),
    medianClicks: median(runs.map((run) => run.clicks.length)),
    missRate: totalClicks ? runs.reduce((total, run) => total + misses(run), 0) / totalClicks : null,
    screens: screensOf(all, latest),
    paths: [...paths.values()].map(({ label, outcome, all: walked }) => ({
      label, outcome, count: walked.length,
      averageMs: average(walked.flatMap((attempt) => attempt.ms ?? [])),
      missRate: average(walked.map((attempt) => attempt.run!.clicks.length ? misses(attempt.run) / attempt.run!.clicks.length : 0))!,
    })).sort((a, b) => b.count - a.count),
    flows: [...flows.values()].sort((a, b) => b.count - a.count),
  };
}

/** One group for a prototype with screens, two for an A/B block, none for an external one. */
export function taskGroups(block: Block, attempts: Attempt[]): TaskGroup[] | null {
  if (block.type === 'variant_comparison') {
    return VARIANT_IDS.map((id) => groupOf(id, attempts.filter((attempt) => attempt.variant === id), variantBlock(block, id)));
  }
  if (!block.config.screens && !attempts.some((attempt) => attempt.run)) return null;
  return [groupOf(null, attempts, block)];
}
