// Usability scores of prototype tasks: SCUS per screen, MIUS per mission and MAUS per study,
// as defined below. test/fixtures/research-scores-reference.sql states the same formulas in SQL.
import type { Attempt } from '@/lib/research/task-results';

export type ScreenScore = {
  id: string; name: string; visits: number;
  /** Percentages: visits that ended the attempt without success, and visits with a click outside the zones. */
  dor: number; mcr: number;
  seconds: number; scus: number;
};
export type MissionScore = {
  attempts: number;
  /** Percentages of the attempts. */
  dsr: number; idsr: number; dropOff: number;
  misclickPenalty: number; durationPenalty: number; mius: number;
  seconds: number | null;
  /** Only the screens of the expected paths: none for a final-screen goal. */
  screens: ScreenScore[];
};

const SCORED = new Set(['direct', 'indirect', 'unfinished', 'abandoned']);
const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** One entry per screen visit, with its time and its clicks outside the zones. */
export function visits({ run, ms }: Pick<Attempt, 'run' | 'ms'>) {
  if (!run) return [];
  const steps = [{ screen: run.path[0], start: 0, end: 0, misses: 0 }];
  let at = 0;
  for (const click of run.clicks) {
    if (!click.hit) {
      steps[at].misses += 1;
      continue;
    }
    steps[at].end = click.t;
    at += 1;
    steps.push({ screen: run.path[at], start: click.t, end: click.t, misses: 0 });
  }
  steps[at].end = Math.max(steps[at].start, ms ?? run.clicks.at(-1)?.t ?? 0);
  return steps.map(({ screen, start, end, misses }) => ({ screen, ms: end - start, misses }));
}

export function missionScore(all: Attempt[]): MissionScore | null {
  // Without a goal there is nothing to succeed at; attempts still open are not counted yet.
  const attempts = all.filter((attempt) => attempt.run && attempt.block.config.goal && SCORED.has(attempt.outcome));
  if (!attempts.length) return null;
  const expected = new Set(attempts.flatMap((attempt) => attempt.block.config.goal!.paths?.flat() ?? []));
  const screens = new Map<string, { name: string; visits: number; exits: number; missed: number; ms: number }>();
  let direct = 0;
  let indirect = 0;
  for (const attempt of attempts) {
    const success = attempt.outcome === 'direct' || attempt.outcome === 'indirect';
    // A final-screen goal has no indirect success: every success counts as direct.
    if (success) {
      if (attempt.outcome === 'indirect' && attempt.block.config.goal!.type === 'path') indirect += 1;
      else direct += 1;
    }
    const steps = visits(attempt);
    steps.forEach((step, index) => {
      if (!expected.has(step.screen)) return;
      const screen = screens.get(step.screen) ?? {
        name: attempt.block.config.screens!.find((item) => item.id === step.screen)?.name || 'Sin nombre',
        visits: 0, exits: 0, missed: 0, ms: 0,
      };
      screen.visits += 1;
      if (!success && index === steps.length - 1) screen.exits += 1;
      if (step.misses) screen.missed += 1;
      screen.ms += step.ms;
      screens.set(step.screen, screen);
    });
  }
  const scored = [...screens].map(([id, screen]) => {
    const dor = 100 * screen.exits / screen.visits;
    const mcr = 100 * screen.missed / screen.visits;
    const seconds = screen.ms / screen.visits / 1000;
    const misclick = mcr * 0.5;
    const duration = Math.min(10, Math.max(0, (seconds - 5) / 2));
    return { id, name: screen.name, visits: screen.visits, dor, mcr, seconds, misclick, duration, scus: Math.max(0, 100 - dor - misclick - duration) };
  });
  const total = attempts.length;
  const dsr = 100 * direct / total;
  const idsr = 100 * indirect / total;
  const misclickPenalty = mean(scored.map((screen) => screen.misclick)) ?? 0;
  const durationPenalty = mean(scored.map((screen) => screen.duration)) ?? 0;
  const times = attempts.flatMap((attempt) => attempt.ms === null ? [] : [attempt.ms]);
  return {
    attempts: total, dsr, idsr, dropOff: 100 - dsr - idsr, misclickPenalty, durationPenalty,
    mius: Math.max(0, dsr + idsr / 2 - misclickPenalty - durationPenalty),
    seconds: times.length ? mean(times)! / 1000 : null,
    screens: scored.map(({ id, name, visits, dor, mcr, seconds, scus }) => ({ id, name, visits, dor, mcr, seconds, scus })).sort((a, b) => b.visits - a.visits),
  };
}

/** MAUS: the plain average of the missions that have attempts. */
export const studyScore = (missions: (MissionScore | null)[]) => mean(missions.flatMap((mission) => mission ? [mission.mius] : []));
