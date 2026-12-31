import type { Replayer } from 'rrweb';

type Events = ConstructorParameters<typeof Replayer>[0];
type RecordedNode = { id: number; attributes?: Record<string, unknown>; childNodes?: RecordedNode[] };

// Click offsets and replay mutations can disagree; choose the nearest recorded screen state.
export function heatmapReplayTime(events: Events, screen: string, target: number): number | null {
  let phoneId: number | undefined;
  let firstSnapshot: number | undefined;
  let sawScreen = false;
  let current: { screen: string; start: number } | undefined;
  const intervals: { screen: string; start: number; end: number }[] = [];
  function change(value: unknown, timestamp: number) {
    if (current) intervals.push({ ...current, end: timestamp });
    sawScreen ||= typeof value === 'string';
    current = typeof value === 'string' ? { screen: value, start: timestamp } : undefined;
  }
  function findPhone(node: RecordedNode): RecordedNode | undefined {
    if (node.attributes?.id === 'phone') return node;
    for (const child of node.childNodes ?? []) {
      const phone = findPhone(child);
      if (phone) return phone;
    }
  }
  for (const event of events) {
    if (typeof event === 'string') continue;
    if (event.type === 2) {
      firstSnapshot ??= event.timestamp;
      const phone = findPhone(event.data.node);
      phoneId = phone?.id;
      change(phone?.attributes?.['data-screen'], event.timestamp);
    } else if (event.type === 3 && event.data.source === 0) {
      if (event.data.removes.some(node => node.id === phoneId)) {
        phoneId = undefined;
        change(undefined, event.timestamp);
      }
      for (const added of event.data.adds) {
        const phone = findPhone(added.node);
        if (phone) { phoneId = phone.id; change(phone.attributes?.['data-screen'], event.timestamp); }
      }
      for (const attribute of event.data.attributes) {
        if (attribute.id === phoneId && Object.hasOwn(attribute.attributes, 'data-screen')) {
          change(attribute.attributes['data-screen'], event.timestamp);
        }
      }
    }
  }
  const last = events.at(-1);
  if (current && last && typeof last !== 'string') intervals.push({ ...current, end: last.timestamp + 1 });
  if (!sawScreen && firstSnapshot !== undefined && firstSnapshot <= target + 60000) return Math.max(firstSnapshot + 1, target);
  let best: number | null = null;
  for (const interval of intervals) {
    if (interval.screen !== screen || interval.end <= interval.start) continue;
    // rrweb pause(t) only applies events strictly before t; exclude the outgoing mutation.
    const time = Math.max(interval.start + 1, Math.min(target, interval.end));
    if (Math.abs(time - target) <= 60000 && (best === null || Math.abs(time - target) < Math.abs(best - target))) best = time;
  }
  return best;
}
