import { describe, expect, it } from 'vitest';
import { fitToView } from './layout.ts';

describe('fitToView', () => {
  it('centres a far-off cloud on the origin and fits it to the view radius', () => {
    const out = fitToView([[-140, 60, 10], [-130, 70, 4], [-150, 50, 7]]);
    const mean = [0, 1, 2].map((d) => out.reduce((s, p) => s + p[d], 0) / out.length);
    mean.forEach((m) => expect(Math.abs(m)).toBeLessThan(1e-9));
    const maxR = Math.max(...out.map((p) => Math.hypot(...p)));
    expect(maxR).toBeCloseTo(6);
  });

  it('leaves a single point at the origin', () => {
    expect(fitToView([[5, 5, 5]])).toEqual([[0, 0, 0]]);
  });
});
