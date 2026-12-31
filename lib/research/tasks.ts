// Image prototypes and their tasks: the screens, what a click does and how an attempt is graded.
// Client-safe. The player, the server and the results all walk the same clicks with replay().
import { z } from 'zod';

export const MAX_SCREENS = 30;
export const MAX_HOTSPOTS = 30;
export const MAX_PATHS = 10;
export const MAX_PATH_SCREENS = 30;
export const MAX_CLICKS = 500;
export const MAX_TASK_MS = 86_400_000;
export const VARIANT_IDS = ['A', 'B'] as const;
export type VariantId = (typeof VARIANT_IDS)[number];

/** Names the server gives to uploaded images; nothing else can be referenced. */
export const IMAGE_NAME = /^\d{13}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/;

const unit = z.number().min(0).max(1);
// Fractions of the screen image, so they hold at any display size.
const hotspotSchema = z.object({ id: z.uuid(), x: unit, y: unit, w: unit, h: unit, target: z.uuid().optional() }).strict();
export type Hotspot = z.infer<typeof hotspotSchema>;
const screenSchema = z.object({
  id: z.uuid(), name: z.string().max(100), image: z.string().regex(IMAGE_NAME), imageAlt: z.string().max(500).optional(), hotspots: z.array(hotspotSchema).max(MAX_HOTSPOTS),
}).strict();
export type Screen = z.infer<typeof screenSchema>;
const goalSchema = z.object({
  type: z.enum(['screen', 'path']),
  screens: z.array(z.uuid()).max(MAX_SCREENS).optional(),
  paths: z.array(z.array(z.uuid()).max(MAX_PATH_SCREENS)).max(MAX_PATHS).optional(),
}).strict();
export type Goal = z.infer<typeof goalSchema>;

/** A prototype is an external URL, or screens with an optional goal. */
export const prototypeFields = {
  url: z.string().max(2000).optional(),
  instructions: z.string().max(5000).optional(),
  screens: z.array(screenSchema).max(MAX_SCREENS).optional(),
  start: z.uuid().optional(),
  goal: goalSchema.optional(),
  /** What participants get instead of the goal itself. */
  hasGoal: z.boolean().optional(),
};
export const variantSchema = z.object({ id: z.enum(VARIANT_IDS), ...prototypeFields }).strict();
export type Variant = z.infer<typeof variantSchema>;
export type Prototype = Omit<Variant, 'id'>;

export const clickSchema = z.object({ s: z.uuid(), x: unit, y: unit, t: z.number().int().min(0).max(MAX_TASK_MS) }).strict();
export const clicksSchema = z.array(clickSchema).max(MAX_CLICKS);
/** `s` is the screen, `t` the milliseconds since the task appeared. */
export type TaskClick = z.infer<typeof clickSchema>;

/** Topmost zone under the point: the last one drawn. Zones without a destination do nothing. */
export function hotspotAt(screen: Screen, x: number, y: number) {
  return screen.hotspots.findLast((spot) => spot.target && x >= spot.x && x <= spot.x + spot.w && y >= spot.y && y <= spot.y + spot.h);
}

export type Run = {
  screen: Screen;
  /** Screens entered, the first one included. */
  path: string[];
  clicks: (TaskClick & { hit: boolean })[];
};

/**
 * Walks the clicks from the start screen. Null when they could not have happened: a click on a
 * screen the person was not on. So the path never has to be taken from the client.
 */
export function replay(prototype: Prototype, clicks: readonly TaskClick[]): Run | null {
  const screens = new Map((prototype.screens ?? []).map((screen) => [screen.id, screen]));
  let screen = screens.get(prototype.start ?? '');
  if (!screen) return null;
  const path = [screen.id];
  const walked: Run['clicks'] = [];
  for (const click of clicks) {
    if (click.s !== screen.id) return null;
    const spot = hotspotAt(screen, click.x, click.y);
    const next: Screen | undefined = spot && screens.get(spot.target!);
    walked.push({ ...click, hit: !!next });
    if (next) {
      screen = next;
      path.push(next.id);
    }
  }
  return { screen, path, clicks: walked };
}

export const TASK_OUTCOMES = {
  direct: 'Éxito directo', indirect: 'Éxito indirecto', unfinished: 'Sin completar', abandoned: 'Abandonó',
} as const;
export type TaskOutcome = keyof typeof TASK_OUTCOMES;

const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * Null for a task without goal. With a final screen, success is direct when no screen was seen
 * twice. With expected paths, direct means exactly one of them; indirect, ending where one ends.
 */
export function gradePath(goal: Goal | undefined, path: string[]): Exclude<TaskOutcome, 'abandoned'> | null {
  if (!goal) return null;
  const last = path.at(-1)!;
  if (goal.type === 'screen') {
    if (!goal.screens?.includes(last)) return 'unfinished';
    return new Set(path).size === path.length ? 'direct' : 'indirect';
  }
  const paths = goal.paths ?? [];
  if (paths.some((expected) => same(expected, path))) return 'direct';
  return paths.some((expected) => expected.at(-1) === last) ? 'indirect' : 'unfinished';
}

/** Screens that can be reached by clicking, the start included. */
export function reachable(prototype: Prototype) {
  const screens = new Map((prototype.screens ?? []).map((screen) => [screen.id, screen]));
  const seen = new Set<string>();
  const queue = screens.has(prototype.start ?? '') ? [prototype.start!] : [];
  while (queue.length) {
    const id = queue.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const spot of screens.get(id)!.hotspots) if (spot.target && screens.has(spot.target)) queue.push(spot.target);
  }
  return seen;
}

export const targetsOf = (screen: Screen | undefined) => [...new Set((screen?.hotspots ?? []).flatMap((spot) => spot.target ?? []))];

/** Why an image prototype cannot be published. */
export function prototypeProblems(prototype: Prototype): string[] {
  const { screens = [], start, goal } = prototype;
  if (!screens.length) return ['Sube al menos una pantalla.'];
  const problems: string[] = [];
  const byId = new Map(screens.map((screen) => [screen.id, screen]));
  if (byId.size !== screens.length) problems.push('Hay pantallas repetidas.');
  if (screens.some((screen) => !screen.name.trim())) problems.push('Cada pantalla necesita un nombre.');
  if (!byId.has(start ?? '')) return [...problems, 'Elige la pantalla inicial.'];
  const spots = screens.flatMap((screen) => screen.hotspots.map((spot) => ({ spot, screen })));
  if (spots.some(({ spot }) => spot.w <= 0 || spot.h <= 0 || spot.x + spot.w > 1.0001 || spot.y + spot.h > 1.0001)) {
    problems.push('Las zonas deben tener tamaño y quedar dentro de la imagen.');
  }
  if (spots.some(({ spot, screen }) => !byId.has(spot.target ?? '') || spot.target === screen.id)) {
    problems.push('Cada zona clicable necesita una pantalla de destino distinta de la suya.');
  }
  if (!goal) return problems;
  if (goal.type === 'screen') {
    const finals = goal.screens ?? [];
    const open = reachable(prototype);
    if (!finals.length) problems.push('Elige al menos una pantalla final.');
    else if (finals.some((id) => !byId.has(id))) problems.push('Una pantalla final ya no existe.');
    else if (finals.includes(start!)) problems.push('La pantalla inicial no puede ser la pantalla final.');
    else if (finals.some((id) => !open.has(id))) problems.push('No se puede llegar a la pantalla final haciendo clic desde el inicio.');
    return problems;
  }
  const paths = goal.paths ?? [];
  if (!paths.length) problems.push('Define al menos un recorrido esperado.');
  paths.forEach((path, index) => {
    const walkable = path.length >= 2 && path[0] === start
      && path.every((id, step) => step === 0 || targetsOf(byId.get(path[step - 1])).includes(id));
    if (!walkable) problems.push(`El recorrido ${index + 1} debe partir en la pantalla inicial y seguir zonas clicables.`);
  });
  return problems;
}

/** What a participant may receive: never the goal. */
export function participantPrototype<T extends Prototype>({ goal, ...prototype }: T) {
  return { ...prototype, ...(goal ? { hasGoal: true } : {}) };
}
