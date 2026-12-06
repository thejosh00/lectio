/**
 * Keeping `concept_memory` in step with the attempts. Written by the app only.
 *
 * An attempt counts for memory when it is the first try, not void, in a daily quiz or
 * practice (not an inline check, and not a placement probe), graded, on a concept that
 * has been introduced, and the first such attempt on that concept that local day. A
 * question with several concepts updates each of them.
 */
import {conceptObservations, fitForgettingScale, scaledDue, scaledRecall, type ForgettingFit, type ForgettingObservation} from '../core/forgetting.ts';
import {countedReviews, replay, reviewsOf, type ReviewCandidate} from '../core/memory.ts';
import type {Memory} from '../core/types.ts';
import type {Ctx} from './context.ts';
import {numberSetting} from './settings.ts';

/** A concept as the counting rule needs it. */
export interface ConceptFacts {
  status: string;
  introduced: string | null;
}

/** Every attempt on these concepts, as counting candidates, by concept id. */
export function reviewCandidates(ctx: Ctx, conceptIds: readonly string[]): Map<string, ReviewCandidate[]> {
  const out = new Map<string, ReviewCandidate[]>(conceptIds.map(id => [id, []]));
  if (conceptIds.length === 0) return out;
  const rows = ctx.db
    .query(
      `SELECT qc.concept_id, a.id, a.at, a.context, a.role, a.attempt_no, a.void, a.score, a.confidence, a.hints_used FROM attempts a
       JOIN question_concepts qc ON qc.question_id = a.question_id WHERE qc.concept_id IN (${conceptIds.map(() => '?').join(', ')})`,
    )
    .all(...conceptIds) as Array<Omit<ReviewCandidate, 'day' | 'void'> & {concept_id: string; void: number}>;
  for (const {concept_id, ...row} of rows) out.get(concept_id)!.push({...row, void: row.void === 1, day: ctx.dayOf(row.at)});
  return out;
}

/** The attempts that count for a concept, oldest first: one per local day. */
function countedFor(ctx: Ctx, conceptId: string): ReviewCandidate[] {
  const concept = ctx.db.query('SELECT status, introduced FROM concepts WHERE id = ?').get(conceptId) as ConceptFacts | null;
  if (concept === null) return [];
  return countedReviews(reviewCandidates(ctx, [conceptId]).get(conceptId)!, concept);
}

/**
 * Recompute the memory of these concepts from their history, and the `counts_for_memory`
 * flag of every attempt that touches them.
 */
export function refreshMemory(ctx: Ctx, conceptIds: Iterable<string>): void {
  const ids = [...new Set(conceptIds)];
  writeStates(ctx, ids);
  // The learner's forgetting scale moves with every answer (#9): refit each subject touched,
  // and when its scale changed, every concept in it falls due on the new scale.
  const subjects = ids.length === 0 ? [] : (ctx.db.query(`SELECT DISTINCT subject_id FROM concepts WHERE id IN (${ids.map(() => '?').join(', ')})`).all(...ids) as Array<{subject_id: string}>);
  for (const {subject_id} of subjects) refitMemory(ctx, subject_id);
  if (ids.length === 0) return;
  refreshFlags(ctx, ids);
}

/** Write the replayed memory of these concepts, due on their subject's forgetting scale. */
function writeStates(ctx: Ctx, ids: readonly string[]): void {
  const retention = numberSetting(ctx.db, 'desired_retention');
  for (const conceptId of ids) {
    const reviews = reviewsOf(countedFor(ctx, conceptId));
    const state = replay(reviews, retention);
    if (state === null) {
      ctx.db.query('DELETE FROM concept_memory WHERE concept_id = ?').run(conceptId);
      continue;
    }
    const subject = ctx.db.query('SELECT subject_id FROM concepts WHERE id = ?').get(conceptId) as {subject_id: string} | null;
    const due = scaledDue(state, subject === null ? 1 : forgettingScale(ctx, subject.subject_id));
    ctx.db
      .query(
        `INSERT INTO concept_memory (concept_id, stability, difficulty, reps, lapses, last_review, due) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(concept_id) DO UPDATE SET stability = excluded.stability, difficulty = excluded.difficulty, reps = excluded.reps,
           lapses = excluded.lapses, last_review = excluded.last_review, due = excluded.due`,
      )
      .run(conceptId, state.stability, state.difficulty, state.reps, state.lapses, state.last_review, due);
  }
}

/** The `counts_for_memory` flag of every attempt that touches these concepts. */
function refreshFlags(ctx: Ctx, ids: readonly string[]): void {
  const cache = new Map<string, Set<string>>();
  const counted = (conceptId: string) => {
    let set = cache.get(conceptId);
    if (set === undefined) {
      set = new Set(countedFor(ctx, conceptId).map(c => c.id));
      cache.set(conceptId, set);
    }
    return set;
  };
  const touched = ctx.db
    .query(`SELECT DISTINCT a.id FROM attempts a JOIN question_concepts qc ON qc.question_id = a.question_id WHERE qc.concept_id IN (${ids.map(() => '?').join(', ')})`)
    .all(...ids) as Array<{id: string}>;
  for (const {id} of touched) {
    const concepts = (ctx.db.query('SELECT qc.concept_id FROM attempts a JOIN question_concepts qc ON qc.question_id = a.question_id WHERE a.id = ?').all(id) as Array<{concept_id: string}>).map(r => r.concept_id);
    const flag = concepts.some(c => counted(c).has(id)) ? 1 : 0;
    ctx.db.query('UPDATE attempts SET counts_for_memory = ? WHERE id = ? AND counts_for_memory != ?').run(flag, id, flag);
  }
}

export interface MemoryView extends Memory {
  /** Retrievability today, 0–1. */
  recall_now: number;
  is_due: boolean;
}

export function memoryOf(ctx: Ctx, conceptId: string, today = ctx.today()): MemoryView | null {
  const row = ctx.db.query('SELECT stability, difficulty, reps, lapses, last_review, due FROM concept_memory WHERE concept_id = ?').get(conceptId) as Memory | null;
  if (row === null) return null;
  return {...row, recall_now: scaledRecall({stability: row.stability, last_review_day: ctx.dayOf(row.last_review)}, today, forgettingScaleOfConcept(ctx, conceptId)), is_due: row.due <= today};
}

// --- the learner's forgetting scale (#9) ------------------------------------------------

/** A subject's forgetting scale as last fitted: 1 (plain FSRS) until there is a fit. */
export function forgettingScale(ctx: Ctx, subjectId: string): number {
  const row = ctx.db.query('SELECT forgetting_scale FROM memory_fit WHERE subject_id = ?').get(subjectId) as {forgetting_scale: number} | null;
  return row?.forgetting_scale ?? 1;
}

export function forgettingScaleOfConcept(ctx: Ctx, conceptId: string): number {
  const row = ctx.db.query('SELECT f.forgetting_scale FROM concepts c JOIN memory_fit f ON f.subject_id = c.subject_id WHERE c.id = ?').get(conceptId) as {forgetting_scale: number} | null;
  return row?.forgetting_scale ?? 1;
}

/**
 * Every delayed outcome in a subject the memory formula could have predicted, each with
 * when it happened: counted reviews after a concept's first, and first tries on finished
 * checkups on a concept with a memory. Limit them to `at < before` for what was known then.
 */
export function forgettingObservations(ctx: Ctx, subjectId: string): ForgettingObservation[] {
  const concepts = ctx.db.query('SELECT id, status, introduced FROM concepts WHERE subject_id = ? ORDER BY id').all(subjectId) as Array<ConceptFacts & {id: string}>;
  if (concepts.length === 0) return [];
  const candidates = reviewCandidates(ctx, concepts.map(c => c.id));
  const finishedExamAttempts = new Set(
    (
      ctx.db
        .query("SELECT a.id FROM attempts a JOIN quizzes z ON z.id = a.quiz_id WHERE z.kind = 'exam' AND z.state = 'finished' AND z.subject_id = ? AND a.context = 'exam'")
        .all(subjectId) as Array<{id: string}>
    ).map(r => r.id),
  );
  const retention = numberSetting(ctx.db, 'desired_retention');
  const out: ForgettingObservation[] = [];
  for (const concept of concepts) {
    const all = candidates.get(concept.id) ?? [];
    const exams = all
      .filter(a => finishedExamAttempts.has(a.id) && a.attempt_no === 1 && !a.void && a.score !== null)
      .map(a => ({at: a.at, day: a.day, score: a.score!}));
    out.push(...conceptObservations(countedReviews(all, concept), exams, retention));
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

export interface StoredFit extends ForgettingFit {
  fitted_at: string | null;
  min_n: number;
}

/** A subject's stored fit, for the measures: plain FSRS with n 0 until the first fit. */
export function memoryFit(ctx: Ctx, subjectId: string): StoredFit {
  const row = ctx.db.query('SELECT forgetting_scale, n, brier_default, brier_fitted, fitted_at FROM memory_fit WHERE subject_id = ?').get(subjectId) as Omit<StoredFit, 'min_n'> | null;
  const min_n = numberSetting(ctx.db, 'memory_fit_min_n');
  return row === null ? {forgetting_scale: 1, n: 0, brier_default: null, brier_fitted: null, fitted_at: null, min_n} : {...row, min_n};
}

/**
 * Refit a subject's forgetting scale from its history and store it. When the scale changed,
 * every concept in the subject is rescheduled on it. Returns the fit.
 */
export function refitMemory(ctx: Ctx, subjectId: string): ForgettingFit {
  const fit = fitForgettingScale(forgettingObservations(ctx, subjectId), numberSetting(ctx.db, 'memory_fit_min_n'));
  const before = forgettingScale(ctx, subjectId);
  ctx.db
    .query(
      `INSERT INTO memory_fit (subject_id, forgetting_scale, n, brier_default, brier_fitted, fitted_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(subject_id) DO UPDATE SET forgetting_scale = excluded.forgetting_scale, n = excluded.n, brier_default = excluded.brier_default,
         brier_fitted = excluded.brier_fitted, fitted_at = excluded.fitted_at`,
    )
    .run(subjectId, fit.forgetting_scale, fit.n, fit.brier_default, fit.brier_fitted, ctx.now());
  if (fit.forgetting_scale !== before) {
    const ids = (ctx.db.query('SELECT m.concept_id FROM concept_memory m JOIN concepts c ON c.id = m.concept_id WHERE c.subject_id = ?').all(subjectId) as Array<{concept_id: string}>).map(r => r.concept_id);
    writeStates(ctx, ids);
  }
  return fit;
}

/** At startup: fit every subject that has memories and no fit yet, so a database from before #9 gets its first. */
export function ensureMemoryFits(ctx: Ctx): void {
  const missing = ctx.db
    .query('SELECT DISTINCT c.subject_id FROM concept_memory m JOIN concepts c ON c.id = m.concept_id WHERE c.subject_id NOT IN (SELECT subject_id FROM memory_fit)')
    .all() as Array<{subject_id: string}>;
  if (missing.length === 0) return;
  ctx.db.transaction(() => {
    for (const {subject_id} of missing) refitMemory(ctx, subject_id);
  })();
}

/** Concepts due for review in a subject (or all), earliest due first. */
export function dueConcepts(ctx: Ctx, subjectId?: string): Array<{concept_id: string; subject_id: string; key: string; title: string; due: string}> {
  const today = ctx.today();
  const sql = `SELECT m.concept_id, c.subject_id, c.key, c.title, m.due FROM concept_memory m JOIN concepts c ON c.id = m.concept_id
     JOIN subjects s ON s.id = c.subject_id
     WHERE m.due <= ? AND c.status = 'introduced' AND s.status = 'active' ${subjectId === undefined ? '' : 'AND c.subject_id = ?'}
     ORDER BY m.due, c.position`;
  return (subjectId === undefined ? ctx.db.query(sql).all(today) : ctx.db.query(sql).all(today, subjectId)) as Array<{concept_id: string; subject_id: string; key: string; title: string; due: string}>;
}
