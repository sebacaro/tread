export type ClickLayout = { frameW?: number; frameH?: number; scrollTop?: number; anchor?: 'bottom' };

// Phone layouts keep vertical positions in pixels when only the screen height changes. Wider layouts reflow
// too much for that, so they keep the plain fraction of the capture.
const MOBILE_MAX_WIDTH = 600;

/** Position of a click, in pixels, on a capture drawn at width x height. */
export function projectClick(point: ClickLayout & { x: number; y: number }, width: number, height: number) {
  const { frameW, frameH, scrollTop = 0, anchor } = point;
  const x = point.x * width;
  if (!frameW || !frameH || frameW > MOBILE_MAX_WIDTH) return { x, y: point.y * height };
  const scale = width / frameW;
  if (anchor === 'bottom') return { x, y: height - (1 - point.y) * frameH * scale };
  return { x, y: (point.y * frameH + scrollTop) * scale };
}
