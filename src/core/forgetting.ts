/**
 * This learner's own forgetting rate (#9). FSRS's default parameters describe an average
 * learner; one fitted number per subject, the forgetting scale k, stretches elapsed time in
 * the forgetting curve: recall(elapsed) = R(elapsed × k, stability). At k = 1 it is plain
 * FSRS. Above 1 the learner forgets faster than the formula assumes, so each concept's
 * effective stability is stability ÷ k and its interval the FSRS interval ÷ k (at least a
 * day). The FSRS replay of stability and difficulty is left as it is.
 *
 * The fit is over delayed outcomes the formula could have predicted: every counted review
 * after a concept's first, and every checkup first try on a concept with a memory, each
 * against the state replayed from the reviews before it. k minimises the Brier score over a
 * fixed log-spaced grid, refined between the grid points beside the best; below `minN`
 * observations it is 1. Pure and deterministic.
 */
import {recallOn, replay, reviewsOf, type ReviewCandidate} from './memory.ts';
import {addDays, daysBetween} from './time.ts';

/** Recall on `day` with a forgetting scale `k` (1: plain FSRS). */
export const scaledRecall = (memory: {stability: number; last_review_day: string}, day: string, k: number): number => recallOn(memory, day, k);

/** The due date with a forgetting scale: the FSRS interval ÷ k, rounded, at least a day. At k = 1, FSRS's own. */
export function scaledDue(memory: {last_review_day: string; due: string}, k: number): string {
  if (k === 1) return memory.due;
  const interval = daysBetween(memory.last_review_day, memory.due);
  return addDays(memory.last_review_day, Math.max(1, Math.round(interval / k)));
}

/** One delayed outcome: the memory as it stood, the day it was tested, and the score (0–1). */
export interface ForgettingObservation {
  /** When the outcome happened, so a fit can be limited to what was known before a moment. */
  at: string;
  stability: number;
  last_review_day: string;
  day: string;
  score: number;
}

/**
 * The observations for one concept: each counted review after the first, against the state
 * replayed from those before it; and each checkup first try (`exams`, already filtered to
 * finished, graded, not void) against the state from the counted reviews before it.
 */
export function conceptObservations(counted: readonly ReviewCandidate[], exams: ReadonlyArray<{at: string; day: string; score: number}>, desiredRetention: number): ForgettingObservation[] {
  const out: ForgettingObservation[] = [];
  const reviews = reviewsOf(counted);
  for (let i = 1; i < counted.length; i++) {
    const state = replay(reviews.slice(0, i), desiredRetention)!;
    out.push({at: counted[i]!.at, stability: state.stability, last_review_day: state.last_review_day, day: counted[i]!.day, score: counted[i]!.score ?? 0});
  }
  for (const exam of exams) {
    const before = reviews.filter(r => r.at < exam.at);
    const state = replay(before, desiredRetention);
    if (state === null) continue;
    out.push({at: exam.at, stability: state.stability, last_review_day: state.last_review_day, day: exam.day, score: exam.score});
  }
  return out;
}

export interface ForgettingFit {
  /** The multiplier on elapsed time: 1 is plain FSRS, above 1 forgets faster. */
  forgetting_scale: number;
  n: number;
  /** Brier score of plain FSRS (k = 1) on the observations, and of the fitted k; null with none. */
  brier_default: number | null;
  brier_fitted: number | null;
}

const GRID_MIN = 0.25;
const GRID_MAX = 8;
const GRID_POINTS = 49;
const REFINE_POINTS = 21;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function brierAt(observations: readonly ForgettingObservation[], k: number): number {
  let sum = 0;
  for (const o of observations) sum += (scaledRecall(o, o.day, k) - o.score) ** 2;
  return sum / observations.length;
}

/** Fit the forgetting scale: below `minN` observations, 1. */
export function fitForgettingScale(observations: readonly ForgettingObservation[], minN: number): ForgettingFit {
  const n = observations.length;
  if (n === 0) return {forgetting_scale: 1, n: 0, brier_default: null, brier_fitted: null};
  const brierDefault = brierAt(observations, 1);
  if (n < minN) return {forgetting_scale: 1, n, brier_default: round3(brierDefault), brier_fitted: round3(brierDefault)};
  const grid = Array.from({length: GRID_POINTS}, (_, i) => GRID_MIN * (GRID_MAX / GRID_MIN) ** (i / (GRID_POINTS - 1)));
  let best = 0;
  let bestScore = Infinity;
  grid.forEach((k, i) => {
    const score = brierAt(observations, k);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  const lo = grid[Math.max(0, best - 1)]!;
  const hi = grid[Math.min(GRID_POINTS - 1, best + 1)]!;
  let k = grid[best]!;
  for (let i = 0; i < REFINE_POINTS; i++) {
    const candidate = lo + ((hi - lo) * i) / (REFINE_POINTS - 1);
    const score = brierAt(observations, candidate);
    if (score < bestScore) {
      bestScore = score;
      k = candidate;
    }
  }
  const rounded = Math.round(k * 100) / 100;
  return {forgetting_scale: rounded, n, brier_default: round3(brierDefault), brier_fitted: round3(brierAt(observations, rounded))};
}
