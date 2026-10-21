import { summarize } from './frame-stats';

describe('summarize', () => {
  it('reports percentiles and frames that missed a vsync', () => {
    const intervals = [...Array<number>(98).fill(16.7), 40, 100];
    const s = summarize(intervals);
    expect(s.frames).toBe(100);
    expect(s.medianMs).toBe(16.7);
    expect(s.maxMs).toBe(100);
    expect(s.jankFrames).toBe(2);
  });

  it('handles no samples', () => {
    expect(summarize([]).frames).toBe(0);
  });
});
