/**
 * A subject's review load for today (#12): the rows the pure rule in
 * `src/core/reviewLoad.ts` reads. Computed on read; nothing is stored.
 *
 * The lesson is the one the learner has to read today (or read today) at their own pace;
 * with none yet but one coming, the budget's share stands in. Answers given today and the
 * questions still waiting in the subject's quizzes use the same room as the reviews.
 * What a finished checkup missed joins the due concepts until it is asked again (#16).
 */
import {learnerLessonEstimate} from '../core/estimate.ts';
import {pendingMisses, reviewLoad, type CheckupTry, type ReviewLoad} from '../core/reviewLoad.ts';
import {addDaysIso} from '../core/time.ts';
import type {Subject} from '../core/types.ts';
import type {Ctx} from './context.ts';
import {calibrationOf, shownSeconds} from './estimate.ts';
import {lessonForDay, readinessOf, unfinishedLessons} from './lessons.ts';
import {dueConcepts, memoryOf} from './memory.ts';

/** The load, and for practice the concept ids of `today` in its order (the tutor reads keys only). */
export interface SubjectReviewLoad {
  load: ReviewLoad;
  today_ids: string[];
}

/**
 * Unanswered questions in the quizzes waiting for the learner: the ready or open daily,
 * placement and practice quizzes (what `visibleQuizzes` shows that is not finished, less checkups).
 */
function waitingQuestions(ctx: Ctx, subjectId: string): string[] {
  const rows = ctx.db
    .query(
      `SELECT qi.question_id FROM quiz_items qi JOIN quizzes z ON z.id = qi.quiz_id
       WHERE z.subject_id = ? AND z.kind != 'exam' AND z.state IN ('ready', 'open')
         AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.quiz_id = qi.quiz_id AND a.question_id = qi.question_id AND a.attempt_no = 1)`,
    )
    .all(subjectId) as Array<{question_id: string}>;
  return rows.map(r => r.question_id);
}

/** First tries today in the subject's quizzes and practice: not inline checks, not checkups. */
function answeredToday(ctx: Ctx, subjectId: string): number {
  const today = ctx.today();
  const rows = ctx.db
    .query(
      `SELECT a.at FROM attempts a JOIN quizzes z ON z.id = a.quiz_id
       WHERE z.subject_id = ? AND a.context IN ('quiz', 'practice') AND a.attempt_no = 1 AND a.at >= ?`,
    )
    .all(subjectId, addDaysIso(ctx.now(), -2)) as Array<{at: string}>;
  return rows.filter(r => ctx.dayOf(r.at) === today).length;
}

/**
 * The subject's introduced concepts that a finished checkup missed and no quiz or practice has
 * asked since (#16), by concept id. Only finished checkups: one still being answered shows in
 * nothing the tutor reads. Voided and disputed answers drop out by themselves.
 */
function checkupMissed(ctx: Ctx, subjectId: string): Map<string, {key: string; finished: string}> {
  const tries = ctx.db
    .query(
      `SELECT c.id AS concept, c.key, z.finished, a.score, a.confidence, a.hints_used FROM attempts a
       JOIN quizzes z ON z.id = a.quiz_id JOIN question_concepts qc ON qc.question_id = a.question_id JOIN concepts c ON c.id = qc.concept_id
       WHERE z.subject_id = ? AND z.kind = 'exam' AND z.state = 'finished' AND a.attempt_no = 1 AND a.void = 0 AND c.status = 'introduced'`,
    )
    .all(subjectId) as Array<CheckupTry & {key: string}>;
  if (tries.length === 0) return new Map();
  const asked = ctx.db
    .query(
      `SELECT qc.concept_id, MAX(a.at) AS at FROM attempts a JOIN quizzes z ON z.id = a.quiz_id JOIN question_concepts qc ON qc.question_id = a.question_id
       WHERE z.subject_id = ? AND a.context IN ('quiz', 'practice') AND a.attempt_no = 1 AND a.void = 0 GROUP BY qc.concept_id`,
    )
    .all(subjectId) as Array<{concept_id: string; at: string}>;
  const keys = new Map(tries.map(t => [t.concept, t.key]));
  return new Map([...pendingMisses(tries, new Map(asked.map(a => [a.concept_id, a.at])))].map(([id, finished]) => [id, {key: keys.get(id)!, finished}]));
}

export function reviewLoadOf(ctx: Ctx, subject: Subject): SubjectReviewLoad {
  const today = ctx.today();
  const calibration = calibrationOf(ctx, subject.id);
  const lesson = unfinishedLessons(ctx, subject.id)[0] ?? lessonForDay(ctx, subject.id, today);
  const written = lesson !== undefined && lesson.state !== 'skipped' ? {minutes: learnerLessonEstimate(shownSeconds(ctx, lesson.id), calibration).minutes} : null;
  const readiness = readinessOf(ctx, subject);
  const waiting = waitingQuestions(ctx, subject.id);
  const asked = new Set(
    waiting.length === 0
      ? []
      : (ctx.db.query(`SELECT DISTINCT concept_id FROM question_concepts WHERE question_id IN (${waiting.map(() => '?').join(', ')})`).all(...waiting) as Array<{concept_id: string}>).map(r => r.concept_id),
  );
  const positions = new Map((ctx.db.query('SELECT id, position FROM concepts WHERE subject_id = ?').all(subject.id) as Array<{id: string; position: number}>).map(c => [c.id, c.position]));
  const missed = checkupMissed(ctx, subject.id);
  const byMemory = dueConcepts(ctx, subject.id);
  const alreadyDue = new Set(byMemory.map(c => c.concept_id));
  const due = [
    ...byMemory.map(c => ({concept_id: c.concept_id, key: c.key, due: c.due})),
    ...[...missed].filter(([id]) => !alreadyDue.has(id)).map(([id, m]) => ({concept_id: id, key: m.key, due: ctx.dayOf(m.finished)})),
  ];
  const load = reviewLoad({
    minutes_per_day: subject.minutes_per_day,
    lesson: written,
    lesson_expected: readiness.ready || readiness.why === 'before_ready_hour',
    seconds_per_question: calibration.seconds_per_question,
    answered_today: answeredToday(ctx, subject.id),
    waiting: waiting.length,
    due: due.map(c => ({key: c.key, recall: memoryOf(ctx, c.concept_id, today)?.recall_now ?? 0, due: c.due, position: positions.get(c.concept_id) ?? 0, in_quiz: asked.has(c.concept_id), checkup_missed: missed.has(c.concept_id)})),
  });
  const idOf = new Map(due.map(c => [c.key, c.concept_id]));
  return {load, today_ids: load.today.map(key => idOf.get(key)!)};
}

/** A local day's practice: its first-try answers and the minutes they took. */
export interface PracticeDay {
  day: string;
  answers: number;
  minutes: number;
}

/** The last `days` local days that had practice answers, oldest first. */
export function practiceDays(ctx: Ctx, subjectId: string, days = 7): PracticeDay[] {
  const rows = ctx.db
    .query(
      `SELECT a.at, a.seconds FROM attempts a JOIN quizzes z ON z.id = a.quiz_id
       WHERE z.subject_id = ? AND a.context = 'practice' AND a.attempt_no = 1 ORDER BY a.at DESC`,
    )
    .all(subjectId) as Array<{at: string; seconds: number}>;
  const byDay = new Map<string, {answers: number; seconds: number}>();
  for (const row of rows) {
    const day = ctx.dayOf(row.at);
    let entry = byDay.get(day);
    if (entry === undefined) {
      if (byDay.size >= days) break;
      entry = {answers: 0, seconds: 0};
      byDay.set(day, entry);
    }
    entry.answers++;
    entry.seconds += row.seconds;
  }
  return [...byDay.entries()].map(([day, d]) => ({day, answers: d.answers, minutes: Math.round(d.seconds / 6) / 10})).sort((a, b) => (a.day < b.day ? -1 : 1));
}
