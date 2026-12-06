/**
 * #9: the learner's own forgetting scale. A multiplier on elapsed time in the FSRS
 * forgetting curve, fitted per subject by the lowest Brier score; 1 is plain FSRS.
 */
import {describe, expect, test} from 'bun:test';
import {conceptObservations, fitForgettingScale, scaledDue, scaledRecall, type ForgettingObservation} from '../../src/core/forgetting.ts';
import {expectedRecall, recallOn, replay, type ReviewCandidate} from '../../src/core/memory.ts';
import {addDays} from '../../src/core/time.ts';

const day = (d: string, rating: 'again' | 'hard' | 'good' | 'easy') => ({day: d, at: `${d}T15:00:00Z`, rating});

/** A seeded generator, so the synthetic learner is the same every run. */
function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Binary outcomes from a learner who forgets `k` times as fast as FSRS assumes. */
function synthetic(k: number, n: number, seed = 7): ForgettingObservation[] {
  const random = lcg(seed);
  return Array.from({length: n}, (_, i) => {
    const stability = 0.5 + random() * 20;
    const elapsed = 1 + Math.floor(random() * 30);
    const last = '2026-09-01';
    const obs = {at: `2026-10-01T00:00:${String(i % 60).padStart(2, '0')}Z`, stability, last_review_day: last, day: addDays(last, elapsed), score: 0};
    return {...obs, score: random() < scaledRecall(obs, obs.day, k) ? 1 : 0};
  });
}

describe('the forgetting scale', () => {
  test('below the minimum n it is 1: plain FSRS', () => {
    const fit = fitForgettingScale(synthetic(2, 29), 30);
    expect(fit.forgetting_scale).toBe(1);
    expect(fit.n).toBe(29);
    expect(fit.brier_fitted).toBe(fit.brier_default);
    expect(fitForgettingScale([], 30)).toEqual({forgetting_scale: 1, n: 0, brier_default: null, brier_fitted: null});
  });

  test('recovers a known scale from a learner who forgets twice as fast, with a better Brier than plain FSRS', () => {
    const fit = fitForgettingScale(synthetic(2, 3000), 30);
    expect(Math.abs(fit.forgetting_scale - 2)).toBeLessThan(0.15);
    expect(fit.brier_fitted!).toBeLessThan(fit.brier_default!);
    // A learner FSRS describes well fits close to 1.
    expect(Math.abs(fitForgettingScale(synthetic(1, 3000, 11), 30).forgetting_scale - 1)).toBeLessThan(0.15);
  });

  test('the fit is deterministic and rounded to two decimals', () => {
    const obs = synthetic(3, 500);
    const a = fitForgettingScale(obs, 30);
    expect(fitForgettingScale(obs, 30)).toEqual(a);
    expect(Math.round(a.forgetting_scale * 100) / 100).toBe(a.forgetting_scale);
  });

  test('at k = 1 recall and due are exactly the plain FSRS ones', () => {
    const state = replay([day('2026-09-12', 'good'), day('2026-09-15', 'good')], 0.9)!;
    for (const d of ['2026-09-15', '2026-09-20', '2026-10-30']) expect(scaledRecall(state, d, 1)).toBe(recallOn(state, d));
    expect(scaledDue(state, 1)).toBe(state.due);
    expect(expectedRecall([[day('2026-09-12', 'good')]], '2026-09-14', 0.9, 1)).toBe(expectedRecall([[day('2026-09-12', 'good')]], '2026-09-14', 0.9));
  });

  test('a scale above 1 lowers recall and brings due forward by the interval ÷ k, never under a day', () => {
    const state = replay([day('2026-09-12', 'good'), day('2026-09-15', 'good')], 0.9)!;
    expect(scaledRecall(state, '2026-09-20', 2)).toBeLessThan(recallOn(state, '2026-09-20'));
    expect(scaledRecall(state, '2026-09-20', 2)).toBeCloseTo(recallOn(state, '2026-09-25'), 12);
    const interval = (Date.parse(state.due) - Date.parse(state.last_review_day)) / 86_400_000;
    expect(scaledDue(state, 2)).toBe(addDays(state.last_review_day, Math.max(1, Math.round(interval / 2))));
    expect(scaledDue({last_review_day: '2026-09-12', due: '2026-09-13'}, 8)).toBe('2026-09-13');
    expect(scaledDue({last_review_day: '2026-09-12', due: '2026-09-22'}, 0.5)).toBe('2026-10-02');
  });
});

describe('observations', () => {
  const candidate = (d: string, score: number): ReviewCandidate => ({id: d, at: `${d}T15:00:00Z`, day: d, context: 'quiz', role: 'review', attempt_no: 1, void: false, score, confidence: 'sure', hints_used: 0});

  test('every counted review after the first, against the state before it; checkups against the reviews before them', () => {
    const counted = [candidate('2026-09-12', 1), candidate('2026-09-15', 0), candidate('2026-09-20', 1)];
    const obs = conceptObservations(counted, [{at: '2026-09-18T10:00:00Z', day: '2026-09-18', score: 0}, {at: '2026-09-01T10:00:00Z', day: '2026-09-01', score: 1}], 0.9);
    expect(obs.map(o => [o.day, o.last_review_day, o.score])).toEqual([
      ['2026-09-15', '2026-09-12', 0],
      ['2026-09-20', '2026-09-15', 1],
      ['2026-09-18', '2026-09-15', 0],
    ]);
    expect(obs[0]!.stability).toBe(replay([day('2026-09-12', 'good')], 0.9)!.stability);
  });
});
