/** Frame-interval statistics from requestAnimationFrame timestamps (ms). */
export interface FrameStats {
  frames: number;
  medianMs: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Frames longer than 1.5× the median interval (missed a vsync at least once). */
  jankFrames: number;
}

export function summarize(intervals: number[]): FrameStats {
  const sorted = [...intervals].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const round = (n: number) => Math.round(n * 10) / 10;
  const median = at(0.5);
  return {
    frames: sorted.length,
    medianMs: round(median),
    p95Ms: round(at(0.95)),
    p99Ms: round(at(0.99)),
    maxMs: round(sorted.at(-1) ?? 0),
    jankFrames: sorted.filter((t) => t > median * 1.5).length,
  };
}

/** Calls `step(i)` once per frame for `frames` frames and measures the intervals. */
export function measureFrames(frames: number, step: (i: number) => void): Promise<FrameStats> {
  return new Promise((resolve) => {
    const intervals: number[] = [];
    let last: number | null = null;
    let i = 0;
    const tick = (now: number) => {
      if (last !== null) intervals.push(now - last);
      last = now;
      if (i >= frames) {
        resolve(summarize(intervals));
        return;
      }
      step(i++);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

export const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));

/** Next frame, or after `ms` when no frames are produced (hidden window, locked screen). */
export const frameOrTimeout = (ms = 250) =>
  Promise.race([
    nextFrame(),
    new Promise<number>((r) => setTimeout(() => r(performance.now()), ms)),
  ]);
