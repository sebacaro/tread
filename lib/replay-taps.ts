// rrweb records client coordinates in the recorded document, already accounting for internal scroll.
export function replayTapPosition(data: { source: number; type?: number; x?: number; y?: number }) {
  if (data.source !== 2 || ![2, 7, 9].includes(data.type ?? -1)
    || !Number.isFinite(data.x) || !Number.isFinite(data.y)) return null;
  return { x: data.x!, y: data.y! };
}

// Wall-clock time keeps taps readable at every playback/skip speed.
export const REPLAY_TAP_DURATION = 700;
