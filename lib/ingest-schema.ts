import { z } from 'zod';

const time = z.number().int().min(0).max(2147483647);
const common = { screen: z.string().max(2000).optional(), t: time.optional() };
const replayFailures = ['timeout', 'load_error', 'session_error', 'unsupported', 'finished_before_ready', 'pagehide'] as const;
export const ingestEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), ...common, hitType: z.enum(['hit', 'stray', 'miss']),
    hotspotId: z.string().max(200).optional(), x: z.number().min(0).max(1), y: z.number().min(0).max(1),
    label: z.string().max(60).optional(), frameW: z.number().min(0).max(20000).optional(),
    frameH: z.number().min(0).max(200000).optional(), scrollTop: z.number().min(0).max(200000).optional(),
    anchor: z.literal('bottom').optional() }).strict(),
  z.object({ type: z.literal('start'), ...common, ref: z.string().max(2048).optional(),
    replayStatus: z.enum(['ready', 'disabled', 'withdrawn', 'declined', ...replayFailures]).optional() }).strict(),
  z.object({ type: z.enum(['finish', 'abandon', 'scroll']), ...common }).strict(),
  z.object({ type: z.literal('replay_error'), ...common, replayError: z.string().max(60).optional(),
    replayHttpStatus: z.number().int().min(100).max(599).optional(),
    replaySeq: z.number().int().min(0).max(2147483647).optional() }).strict(),
  z.object({ type: z.literal('mousemove'), ...common, screen: z.string().min(1).max(2000),
    gridX: z.number().int().min(0).max(19), gridY: z.number().int().min(0).max(19),
    count: z.number().int().min(1).max(2147483647) }).strict(),
]);

// 256 KB already bounds mousemove batches below 4096 cells; allow many screens per flush.
export const ingestBodySchema = z.object({
  sessionId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  events: z.array(ingestEventSchema).min(1).max(8192),
}).strict().refine(body => {
  const cells = body.events.filter(event => event.type === 'mousemove');
  return cells.length <= 4096 && new Set(body.events.map(event => event.screen).filter(Boolean)).size <= 100;
});
