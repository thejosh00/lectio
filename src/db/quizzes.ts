/**
 * Quizzes: today's questions plus reviews brought back from earlier days.
 *
 * `ready` → `open` → `finished`. A daily quiz whose lesson has new items opens only once
 * that lesson is finished. When the tutor submits a new daily quiz for a subject, any
 * earlier one still `ready` becomes `superseded` (its reviews are stale); a started quiz
 * is never superseded. The tutor can revise one still `ready`, in place. Practice is the one
 * quiz the app assembles itself.
 */
import {AppError, EXIT_USAGE, failed, notFound, usageError} from '../core/errors.ts';
import {Invalid, readQuiz, type QuizInput, type QuizItemInput} from '../core/submission.ts';
import {daysBetween, isDay} from '../core/time.ts';
import {isQuizKind, type ItemRole, type Lesson, type Question, type Quiz, type QuizKind, type Subject} from '../core/types.ts';
import {questionSeconds} from '../blocks/question.ts';
import {questionFigureAssets, questionFigureWarnings} from '../core/figureLint.ts';
import {leansOn} from '../core/standaloneLint.ts';
import {dayBudget, dayBudgetWarning, learnerQuizEstimate, type DayBudget, type QuizLearnerEstimate} from '../core/estimate.ts';
import {calibrationOf, dayLessonEstimate, quizSeconds} from './estimate.ts';
import {assetLabels, svgWarnings} from './assets.ts';
import {attemptFromRow, outcomeOf, type AttemptRow, type Outcome} from './attemptRows.ts';
import {conceptIds} from './concepts.ts';
import type {Ctx} from './context.ts';
import {getLesson, invalid, requireLessonOf, subjectFacts} from './lessons.ts';
import {refitMemory} from './memory.ts';
import {checkVariant, getQuestion, insertQuestion, learnerView, retireQuestion, type LearnerQuestion} from './questions.ts';
import {resolveId} from './refs.ts';
import {reviewLoadOf} from './reviewLoad.ts';
import {runFor} from './runs.ts';
import {numberSetting} from './settings.ts';
import {getSubject} from './subjects.ts';

export function getQuiz(ctx: Ctx, id: string): Quiz | undefined {
  return (ctx.db.query('SELECT * FROM quizzes WHERE id = ?').get(id) as Quiz | null) ?? undefined;
}

export function resolveQuiz(ctx: Ctx, ref: string | undefined): Quiz {
  const quiz = getQuiz(ctx, resolveId(ctx, 'quiz', ref));
  if (quiz === undefined) throw notFound(`no quiz "${ref}"`);
  return quiz;
}

export interface QuizItem {
  position: number;
  question_id: string;
  role: ItemRole;
  /** The tutor's prediction for the first try; agents only see it before an answer. */
  predicted: number | null;
}

export function quizItems(ctx: Ctx, quizId: string): QuizItem[] {
  return ctx.db.query('SELECT position, question_id, role, predicted FROM quiz_items WHERE quiz_id = ? ORDER BY position').all(quizId) as QuizItem[];
}

/** First attempts at each question in the quiz, by question id. */
function firstAttempts(ctx: Ctx, quizId: string): Map<string, AttemptRow> {
  const rows = ctx.db.query('SELECT * FROM attempts WHERE quiz_id = ? AND attempt_no = 1').all(quizId) as AttemptRow[];
  return new Map(rows.map(r => [r.question_id, r]));
}

/** A checkup that has waited `exam_expire_days` without being finished: it is skipped (M12). */
export function isExpired(ctx: Ctx, quiz: Quiz): boolean {
  return quiz.kind === 'exam' && (quiz.state === 'ready' || quiz.state === 'open') && daysBetween(quiz.day, ctx.today()) >= numberSetting(ctx.db, 'exam_expire_days');
}

/** Why a quiz can't be opened yet, or undefined if it can. */
export function openBlocker(ctx: Ctx, quiz: Quiz): string | undefined {
  if (quiz.state === 'superseded') return 'A newer quiz replaced this one.';
  if (quiz.kind === 'exam' && (quiz.state === 'skipped' || isExpired(ctx, quiz))) return 'This checkup waited too long and was skipped.';
  if (quiz.state === 'skipped') return 'It was skipped with its lesson.';
  if (quiz.lesson_id === null || quiz.kind !== 'daily') return undefined;
  const hasNew = quizItems(ctx, quiz.id).some(i => i.role === 'new');
  const lesson = getLesson(ctx, quiz.lesson_id);
  if (hasNew && lesson !== undefined && lesson.state !== 'finished') return `Opens once you finish the lesson, “${lesson.title}”.`;
  return undefined;
}

export interface QuizProgress {
  total: number;
  answered: number;
  graded: number;
  /** Mean first-try score over graded items, 0–1; null before any. */
  score: number | null;
  by_role: Record<string, {total: number; answered: number; right: number}>;
}

export function progressOf(ctx: Ctx, quiz: Quiz): QuizProgress {
  const items = quizItems(ctx, quiz.id);
  const firsts = firstAttempts(ctx, quiz.id);
  const byRole: Record<string, {total: number; answered: number; right: number}> = {};
  let answered = 0;
  let graded = 0;
  let sum = 0;
  for (const item of items) {
    const role = (byRole[item.role] ??= {total: 0, answered: 0, right: 0});
    role.total++;
    const attempt = firsts.get(item.question_id);
    if (attempt === undefined) continue;
    answered++;
    role.answered++;
    if (attempt.score !== null) {
      graded++;
      sum += attempt.score;
      if (attempt.score >= 1) role.right++;
    }
  }
  return {total: items.length, answered, graded, score: graded === 0 ? null : sum / graded, by_role: byRole};
}

export interface QuizItemView {
  position: number;
  role: ItemRole;
  question: LearnerQuestion | Question;
  answered: Outcome | null;
  /** Agents only: the prediction the item was written with. The learner sees it in `answered`, once graded. */
  predicted?: number | null;
}

export interface QuizDetail extends Quiz {
  subject: {id: string; title: string};
  lesson: {id: string; title: string; state: string} | null;
  items: QuizItemView[];
  progress: QuizProgress;
  /** Why it can't be opened yet; null when it can. */
  blocked: string | null;
  estimate_minutes: number;
  /** The concepts its questions touch. */
  concepts: Array<{key: string; title: string}>;
}

export function quizDetail(ctx: Ctx, quiz: Quiz): QuizDetail {
  const subject = getSubject(ctx, quiz.subject_id)!;
  const lesson = quiz.lesson_id === null ? undefined : getLesson(ctx, quiz.lesson_id);
  const firsts = firstAttempts(ctx, quiz.id);
  const items: QuizItemView[] = [];
  for (const item of quizItems(ctx, quiz.id)) {
    const question = getQuestion(ctx, item.question_id);
    if (question === undefined) continue;
    const attempt = firsts.get(question.id);
    items.push({
      position: item.position,
      role: item.role,
      question: ctx.isAgent ? question : learnerView(question),
      answered: attempt === undefined ? null : outcomeOf(ctx, attemptFromRow(attempt), question),
      ...(ctx.isAgent ? {predicted: item.predicted} : {}),
    });
  }
  const labels = assetLabels(ctx);
  const concepts = ctx.db
    .query(
      `SELECT DISTINCT c.key, c.title, c.position FROM quiz_items qi JOIN question_concepts qc ON qc.question_id = qi.question_id
       JOIN concepts c ON c.id = qc.concept_id WHERE qi.quiz_id = ? ORDER BY c.position`,
    )
    .all(quiz.id) as Array<{key: string; title: string}>;
  return {
    ...quiz,
    subject: {id: subject.id, title: subject.title},
    lesson: lesson === undefined ? null : {id: lesson.id, title: lesson.title, state: lesson.state},
    items,
    progress: progressOf(ctx, quiz),
    blocked: openBlocker(ctx, quiz) ?? null,
    estimate_minutes: Math.max(1, Math.round(items.reduce((total, item) => total + questionSeconds(item.question, labels), 0) / 60)),
    concepts: concepts.map(c => ({key: c.key, title: c.title})),
  };
}

export function openQuiz(ctx: Ctx, quiz: Quiz): Quiz {
  if (quiz.state === 'open' || quiz.state === 'finished') return quiz;
  const blocker = openBlocker(ctx, quiz);
  if (blocker !== undefined) throw failed(`this quiz can't be opened yet. ${blocker}`);
  ctx.db.query("UPDATE quizzes SET state = 'open', opened = ? WHERE id = ?").run(ctx.now(), quiz.id);
  ctx.event('quiz', quiz.id, {kind: 'opened'});
  return getQuiz(ctx, quiz.id)!;
}

/** Finish a quiz once every item has a graded first try. */
export function maybeFinishQuiz(ctx: Ctx, quizId: string): boolean {
  const quiz = getQuiz(ctx, quizId);
  if (quiz === undefined || quiz.state !== 'open') return false;
  const progress = progressOf(ctx, quiz);
  if (progress.graded < progress.total) return false;
  ctx.db.query("UPDATE quizzes SET state = 'finished', finished = ? WHERE id = ?").run(ctx.now(), quiz.id);
  ctx.event('quiz', quiz.id, {kind: 'finished', score: progress.score});
  // A finished checkup's first tries feed the learner's forgetting scale (#9).
  if (quiz.kind === 'exam') refitMemory(ctx, quiz.subject_id);
  return true;
}

export interface QuizSubmitResult {
  quiz: Quiz;
  existing: boolean;
  question_ids: string[];
  superseded: string[];
  /** Its questions' generic estimate, added up. */
  estimate_minutes: number;
  /** At this learner's pace in the subject (#6); null when the day was already there. */
  learner_estimate: QuizLearnerEstimate | null;
  /** The day's real total: its lesson and this quiz at this learner's pace, against the budget (#10); null when the day was already there. */
  day_budget: DayBudget | null;
  warnings: string[];
}

const genericMinutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));

/** What a reader at phone width would notice about the new questions' pictures (M19). */
function figureWarningsOf(ctx: Ctx, items: readonly QuizItemInput[]): string[] {
  const questions = items.flatMap((item, i) => (item.question === undefined ? [] : [{question: item.question, path: `items[${i}].question`}]));
  const svg = svgWarnings(ctx, questionFigureAssets(questions.map(q => q.question)));
  return questions.flatMap(q => questionFigureWarnings(q.question, q.path, svg));
}

/** Things worth saying about a valid quiz's predictions: missing ones, and new items aimed off target. */
function predictionWarnings(items: readonly QuizItemInput[], kind: QuizKind, target: number): string[] {
  if (kind === 'placement') return [];
  const warnings: string[] = [];
  const missing = items.filter(i => i.predicted === null).length;
  if (missing > 0) warnings.push(`${missing} of ${items.length} items have no predict: give each your honest probability that the first try scores 1`);
  const fresh = items.filter(i => i.role === 'new' && i.predicted !== null);
  if (fresh.length > 0) {
    const mean = fresh.reduce((sum, i) => sum + i.predicted!, 0) / fresh.length;
    if (Math.abs(mean - target) > 0.1) {
      warnings.push(`you predict ${Math.round(mean * 100)}% on today's new items against a target of ${Math.round(target * 100)}%: change the questions (${mean > target ? 'harder' : 'easier'}), not the predictions`);
    }
  }
  return warnings;
}

interface CheckedQuiz {
  input: QuizInput;
  lesson: Lesson | undefined;
  existing: ReadonlyMap<number, string>;
  variants: ReadonlyMap<number, string | null>;
}

/** Everything a submit and a revise both refuse: the shape, the lesson, and each item's question. */
function checkQuiz(ctx: Ctx, subject: Subject, raw: unknown, kind: QuizKind, day: string, diagrams: ReadonlyMap<string, string | null> | undefined): CheckedQuiz {
  let quizInput;
  try {
    quizInput = readQuiz(raw, subjectFacts(ctx, subject.id, diagrams), kind);
  } catch (error) {
    if (error instanceof Invalid) throw invalid(error);
    throw error;
  }
  let lesson: Lesson | undefined;
  if (quizInput.lesson !== null) {
    lesson = requireLessonOf(ctx, subject.id, quizInput.lesson);
    if (lesson.day !== day) throw failed(`the quiz is for ${day}, but lesson ${lesson.id} is for ${lesson.day}`);
    if (lesson.state === 'skipped') throw failed('that lesson was skipped');
  }
  // Existing questions must be this subject's, active, and asked once.
  const errors: Array<{path: string; message: string}> = [];
  const resolvedExisting = new Map<number, string>();
  const seen = new Set<string>();
  quizInput.items.forEach((item: QuizItemInput, i) => {
    if (item.existing === undefined) return;
    let question: Question | undefined;
    try {
      question = getQuestion(ctx, resolveId(ctx, 'question', item.existing));
    } catch {
      question = undefined;
    }
    if (question === undefined || question.subject_id !== subject.id) errors.push({path: `items[${i}].existing`, message: `no question "${item.existing}" in this subject`});
    else if (question.status !== 'active') errors.push({path: `items[${i}].existing`, message: `question ${question.id} is retired`});
    else if (seen.has(question.id)) errors.push({path: `items[${i}].existing`, message: `question ${question.id} is already in this quiz`});
    else {
      seen.add(question.id);
      resolvedExisting.set(i, question.id);
    }
  });
  const variants = new Map<number, string | null>();
  quizInput.items.forEach((item, i) => {
    if (item.question === undefined) return;
    try {
      variants.set(i, checkVariant(ctx, subject.id, item.question.variant_of, `items[${i}].question`));
    } catch (error) {
      if (error instanceof AppError) errors.push(...((error.extra['errors'] as typeof errors | undefined) ?? [{path: `items[${i}].question.variant_of`, message: error.message}]));
      else throw error;
    }
  });
  if (errors.length > 0) {
    throw new AppError(`the quiz has ${errors.length === 1 ? 'a problem' : `${errors.length} problems`}: ${errors.map(e => `${e.path}: ${e.message}`).join('; ')}`, EXIT_USAGE, {errors});
  }
  return {input: quizInput, lesson, existing: resolvedExisting, variants};
}

function insertItems(ctx: Ctx, quizId: string, subjectId: string, checked: CheckedQuiz, runId: string | null): string[] {
  const ids = conceptIds(ctx, subjectId);
  return checked.input.items.map((item, position) => {
    const questionId =
      item.existing !== undefined
        ? checked.existing.get(position)!
        : insertQuestion(ctx, item.question, {subjectId, lessonId: checked.lesson?.id ?? null, runId, conceptIds: ids, variantOf: checked.variants.get(position) ?? null}).id;
    ctx.db.query('INSERT INTO quiz_items (quiz_id, position, question_id, role, predicted) VALUES (?, ?, ?, ?, ?)').run(quizId, position, questionId, item.role, item.predicted);
    return questionId;
  });
}

/** The estimates and warnings a submit and a revise both answer with. */
function writtenQuiz(ctx: Ctx, subject: Subject, quizId: string, day: string, kind: QuizKind, items: readonly QuizItemInput[], questionIds: string[], superseded: string[], extraWarnings: string[] = []): QuizSubmitResult {
  // The quiz and the day's lesson at this learner's pace, against the day's budget (#6).
  const timing = quizSeconds(ctx, quizId);
  const calibration = calibrationOf(ctx, subject.id);
  const learner = learnerQuizEstimate(timing, calibration);
  const dayInput = {minutes_per_day: subject.minutes_per_day, lesson: dayLessonEstimate(ctx, subject.id, day, calibration), quiz: learner};
  const overDay = dayBudgetWarning(dayInput);
  return {
    quiz: getQuiz(ctx, quizId)!,
    existing: false,
    question_ids: questionIds,
    superseded,
    estimate_minutes: genericMinutes(timing.generic_seconds),
    learner_estimate: learner,
    day_budget: dayBudget(dayInput),
    warnings: [...predictionWarnings(items, kind, numberSetting(ctx.db, 'target_accuracy')), ...(overDay === null ? [] : [overDay]), ...figureWarningsOf(ctx, items), ...extraWarnings],
  };
}

/** `diagrams`: the mermaid check's verdicts for the quiz's figures (`src/server/diagrams.ts`). */
export function submitQuiz(ctx: Ctx, subject: Subject, input: {day: string | undefined; run: string | undefined; kind: string | undefined; quiz: unknown; diagrams?: ReadonlyMap<string, string | null>}): QuizSubmitResult {
  const runId = runFor(ctx, input.run);
  const kind = (input.kind ?? 'daily') as QuizKind;
  if (!isQuizKind(kind) || kind === 'practice' || kind === 'exam') throw usageError('--kind must be daily or placement (practice quizzes are assembled by the app; checkups are the examiner\'s)');
  const day = input.day ?? ctx.today();
  if (!isDay(day)) throw usageError(`--day must be a date like 2026-09-12, not "${day}"`);
  const existing = ctx.db.query("SELECT * FROM quizzes WHERE subject_id = ? AND day = ? AND kind IN ('daily', 'placement')").get(subject.id, day) as Quiz | null;
  if (existing !== null) {
    return {quiz: existing, existing: true, question_ids: quizItems(ctx, existing.id).map(i => i.question_id), superseded: [], estimate_minutes: genericMinutes(quizSeconds(ctx, existing.id).generic_seconds), learner_estimate: null, day_budget: null, warnings: []};
  }
  const today = ctx.today();
  if (day !== today) throw failed(`quizzes are written for today (${today}), not ${day}`, {today});
  if (subject.status !== 'active') throw failed(`${subject.title} is ${subject.status}`);

  const checked = checkQuiz(ctx, subject, input.quiz, kind, day, input.diagrams);
  const id = ctx.newId();
  ctx.db
    .query('INSERT INTO quizzes (id, subject_id, day, kind, lesson_id, rationale, run_id, added_by, state, added) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, subject.id, day, kind, checked.lesson?.id ?? null, checked.input.rationale.trim(), runId, ctx.actor, 'ready', ctx.now());
  const questionIds = insertItems(ctx, id, subject.id, checked, runId);
  const superseded = (
    ctx.db.query("SELECT id FROM quizzes WHERE subject_id = ? AND kind = 'daily' AND state = 'ready' AND day < ?").all(subject.id, day) as Array<{id: string}>
  ).map(r => r.id);
  if (kind === 'daily') {
    for (const old of superseded) {
      ctx.db.query("UPDATE quizzes SET state = 'superseded' WHERE id = ?").run(old);
      ctx.event('quiz', old, {kind: 'superseded', by: id});
    }
  }
  ctx.event('quiz', id, {kind: 'added', subject_id: subject.id, day, quiz_kind: kind, items: questionIds.length});
  return writtenQuiz(ctx, subject, id, day, kind, checked.input.items, questionIds, kind === 'daily' ? superseded : []);
}

/**
 * A question this quiz wrote, as opposed to one it brought back: added with or after the
 * quiz, by its run, and not an inline check of a lesson. Nothing records this directly.
 */
function wroteQuestion(ctx: Ctx, quiz: Quiz, question: Question): boolean {
  if (question.run_id !== quiz.run_id || question.added < quiz.added) return false;
  const inline = ctx.db.query("SELECT 1 FROM blocks WHERE type = 'question' AND json_extract(body, '$.question_id') = ? LIMIT 1").get(question.id);
  return inline === null;
}

/**
 * Replace an unopened quiz's rationale and items, with the checks a submit runs. A question
 * the old version wrote and the new one drops is retired, so a wrong one can't come back in
 * practice; one already in use elsewhere stays, and a warning says so.
 */
export function reviseQuiz(ctx: Ctx, quiz: Quiz, input: {quiz: unknown; diagrams?: ReadonlyMap<string, string | null>}): QuizSubmitResult {
  if (quiz.kind !== 'daily' && quiz.kind !== 'placement') throw failed(`only a daily or placement quiz can be revised; this one is ${quiz.kind === 'practice' ? 'assembled by the app' : "the examiner's"}`);
  if (quiz.state !== 'ready') throw failed(`only a quiz that hasn't been opened can be revised; this one is ${quiz.state}. Fix single questions with "lectio question fix".`);
  const subject = getSubject(ctx, quiz.subject_id)!;
  const checked = checkQuiz(ctx, subject, input.quiz, quiz.kind, quiz.day, input.diagrams);
  const beforeItems = quizItems(ctx, quiz.id);
  ctx.db.query('DELETE FROM quiz_items WHERE quiz_id = ?').run(quiz.id);
  ctx.db.query('UPDATE quizzes SET lesson_id = ?, rationale = ? WHERE id = ?').run(checked.lesson?.id ?? null, checked.input.rationale.trim(), quiz.id);
  const questionIds = insertItems(ctx, quiz.id, subject.id, checked, quiz.run_id);

  const retired: string[] = [];
  const kept: string[] = [];
  for (const item of beforeItems) {
    if (questionIds.includes(item.question_id)) continue;
    const question = getQuestion(ctx, item.question_id);
    if (question === undefined || !wroteQuestion(ctx, quiz, question)) continue;
    const inUse = ctx.db
      .query('SELECT 1 FROM quiz_items WHERE question_id = ? UNION ALL SELECT 1 FROM attempts WHERE question_id = ? LIMIT 1')
      .get(question.id, question.id);
    if (inUse !== null) {
      kept.push(question.id);
      continue;
    }
    retireQuestion(ctx, question);
    retired.push(question.id);
  }
  ctx.event('quiz', quiz.id, {kind: 'revised', before: {lesson_id: quiz.lesson_id, rationale: quiz.rationale, items: beforeItems}, retired});
  const stillActive = kept.map(id => `question ${id} left this quiz but is already in use elsewhere, so it stays in the bank: if it is wrong, fix it with "lectio question fix"`);
  return writtenQuiz(ctx, subject, quiz.id, quiz.day, quiz.kind, checked.input.items, questionIds, [], stillActive);
}

/**
 * Practice: the one quiz the app assembles. For each of today's reviews (#12: the due concepts
 * that fit the day, what a checkup missed first, then lowest recall), one active question tagged with it that stands alone,
 * preferring the one answered least recently. No judgement is involved, so it needs no tutor.
 * `due` is every due concept, `today` those practice offers now, `put_off` those left for another day.
 */
export function assemblePractice(ctx: Ctx, subject: Subject, max?: number): {quiz: Quiz | null; existing: boolean; due: number; today: number; put_off: number} {
  const cap = Math.min(max ?? numberSetting(ctx.db, 'practice_max'), numberSetting(ctx.db, 'practice_max'));
  const open = ctx.db.query("SELECT * FROM quizzes WHERE subject_id = ? AND kind = 'practice' AND state IN ('ready', 'open') ORDER BY added DESC LIMIT 1").get(subject.id) as Quiz | null;
  const {load, today_ids: todayIds} = reviewLoadOf(ctx, subject);
  const counts = {due: load.due, today: load.today.length, put_off: load.put_off};
  if (open !== null) return {quiz: open, existing: true, ...counts};
  const picked: string[] = [];
  for (const conceptId of todayIds) {
    if (picked.length >= cap) break;
    const candidates = ctx.db
      .query(
        `SELECT q.id, q.prompt, (SELECT MAX(a.at) FROM attempts a WHERE a.question_id = q.id) AS last
         FROM questions q JOIN question_concepts qc ON qc.question_id = q.id
         WHERE qc.concept_id = ? AND q.status = 'active'
         ORDER BY last IS NOT NULL, last, q.added`,
      )
      .all(conceptId) as Array<{id: string; prompt: string; last: string | null}>;
    // One that points back at its lesson ("Same `img` as above") can't be answered here: skip it until it is rewritten.
    const choice = candidates.find(c => !picked.includes(c.id) && leansOn(c.prompt).length === 0);
    if (choice !== undefined) picked.push(choice.id);
  }
  if (picked.length === 0) return {quiz: null, existing: false, ...counts};
  const id = ctx.newId();
  const rationale = `${counts.today} review${counts.today === 1 ? '' : 's'} for today${counts.put_off > 0 ? `; ${counts.put_off} put off` : ''}`;
  ctx.db
    .query("INSERT INTO quizzes (id, subject_id, day, kind, lesson_id, rationale, run_id, added_by, state, added) VALUES (?, ?, ?, 'practice', NULL, ?, NULL, ?, 'ready', ?)")
    .run(id, subject.id, ctx.today(), rationale, ctx.actor, ctx.now());
  picked.forEach((questionId, position) => ctx.db.query("INSERT INTO quiz_items (quiz_id, position, question_id, role) VALUES (?, ?, ?, 'review')").run(id, position, questionId));
  ctx.event('quiz', id, {kind: 'added', subject_id: subject.id, quiz_kind: 'practice', items: picked.length});
  return {quiz: getQuiz(ctx, id)!, existing: false, ...counts};
}

/** Quizzes the learner should see for a subject: unfinished ones, and today's. Checkups only for those who may see them. */
export function visibleQuizzes(ctx: Ctx, subjectId: string): Quiz[] {
  const quizzes = ctx.db
    .query(`SELECT * FROM quizzes WHERE subject_id = ? AND (state IN ('ready', 'open') OR day = ?) AND state != 'superseded' ${ctx.seesExams ? '' : "AND kind != 'exam'"} ORDER BY day, added`)
    .all(subjectId, ctx.today()) as Quiz[];
  return quizzes.filter(q => !isExpired(ctx, q));
}

export function listQuizzes(ctx: Ctx, filter: {subjectId?: string; limit?: number}): Quiz[] {
  const hidden = ctx.seesExams ? '' : "kind != 'exam'";
  return (
    filter.subjectId === undefined
      ? ctx.db.query(`SELECT * FROM quizzes ${hidden === '' ? '' : `WHERE ${hidden}`} ORDER BY day DESC, added DESC LIMIT ?`).all(filter.limit ?? 100)
      : ctx.db.query(`SELECT * FROM quizzes WHERE subject_id = ? ${hidden === '' ? '' : `AND ${hidden}`} ORDER BY day DESC, added DESC LIMIT ?`).all(filter.subjectId, filter.limit ?? 100)
  ) as Quiz[];
}
