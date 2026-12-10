/**
 * #10: the day check uses the quiz's own estimate. A lesson submitted before its quiz used
 * to be judged against the quiz's budget share and told to cut an idea, though the real quiz
 * was often shorter and the day fit. Now the tutor can give `--quiz-items`, the quiz submit
 * and revise return the day's real total as `day_budget`, and the share-only warning says how
 * long the quiz can be instead.
 */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import {answerQ, ownershipLesson, ownershipQuiz, rustSubject, startRun, submitLesson, submitQuiz} from '../helpers/fixtures.ts';
import {startInstance, type Instance} from '../helpers/instance.ts';

let lc: Instance;
beforeEach(async () => {
  lc = await startInstance();
});
afterEach(async () => {
  await lc.stop();
});

const TUTOR = {as: 'agent:tutor'};
const ACTIVE = 600;
const DAY_WARNING = 'for this learner';

const activity = (lesson: string, body: unknown) =>
  fetch(`${lc.url}/api/lessons/${lesson}/activity`, {method: 'POST', headers: {authorization: `Bearer ${lc.token('you')}`, 'content-type': 'application/json'}, body: JSON.stringify(body)});

const lessonFor = (day: number) => ownershipLesson({concepts: [{key: 'ownership', role: day === 0 ? 'new' : 'deepen'}]});

/** Three days of a slow learner (600 s a lesson, 120 s a question), so the subject is calibrated. */
async function calibrated(): Promise<string> {
  const subject = await rustSubject(lc);
  for (let day = 0; day < 3; day++) {
    const run = await startRun(lc);
    const id = (await submitLesson(lc, subject, run, lessonFor(day))).json.lesson.id as string;
    expect((await activity(id, {active_seconds: ACTIVE})).status).toBe(200);
    await lc.j(['finish', id]);
    const q = await submitQuiz(lc, subject, run, ownershipQuiz(id));
    const answers = ['owner', 'scope', 'One owner.'];
    for (const [i, question] of (q.json.question_ids as string[]).entries()) await answerQ(lc, {question, quiz: q.json.quiz.id, answer: answers[i], seconds: 120});
    await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'day'], TUTOR);
    lc.advance({days: 1});
  }
  return subject;
}

/** The ownership quiz cut to its first `n` questions (at 120 s each: 2 min a question). */
const quizOf = (lesson: string, n: number) => {
  const quiz = ownershipQuiz(lesson);
  return {...quiz, items: quiz.items.slice(0, n)};
};

const dayWarnings = (json: {warnings: string[]}) => json.warnings.filter(w => w.startsWith(DAY_WARNING));

test('the lesson warns on the share, fits on a planned quiz, and the quiz submit and revise give the real day', async () => {
  const subject = await calibrated();
  const run = await startRun(lc);

  // No quiz and no plan: the share (6 of 15) stands in, and the warning says how long the quiz can be.
  const lesson = await submitLesson(lc, subject, run, lessonFor(3));
  expect(lesson.code).toBe(0);
  const L = lesson.json.learner_estimate.minutes as number;
  expect(L).toBeGreaterThan(9);
  expect(L).toBeLessThan(13);
  expect(lesson.json.day_budget).toEqual({minutes_per_day: 15, lesson_minutes: L, quiz_minutes: 6, quiz_from: 'share', total_minutes: L + 6, over: true, calibrated: true});
  expect(dayWarnings(lesson.json)).toEqual([
    `for this learner, the lesson about ${L} min and the quiz's share of 6 min come to about ${L + 6} min, over this subject's 15 min/day. Keep the quiz to about ${15 - L} min (15 − ${L}) or cut an idea; the quiz submit checks the day again with the quiz's own estimate.`,
  ]);
  const id = lesson.json.lesson.id as string;

  // A planned quiz that fits: 2 questions at 120 s. No warning.
  const fits = await lc.j(['lesson', 'revise', id, '--quiz-items', '2', '--file', lc.file('lesson.json', lessonFor(3))], TUTOR);
  expect(fits.code).toBe(0);
  expect(fits.json.day_budget).toEqual({minutes_per_day: 15, lesson_minutes: L, quiz_minutes: 4, quiz_from: 'planned', total_minutes: L + 4, over: false, calibrated: true});
  expect(dayWarnings(fits.json)).toEqual([]);

  // A planned quiz that doesn't: 3 questions, 6 min. The warning names the plan.
  const planned = await lc.cli(['lesson', 'revise', id, '--quiz-items', '3', '--file', lc.file('lesson.json', lessonFor(3))], TUTOR);
  expect(planned.code).toBe(0);
  expect(planned.stdout).toContain(`day: lesson ${L} + quiz 6 (planned) = ${L + 6} of 15 min`);
  expect(planned.stdout).toContain(
    `warning: for this learner, the lesson about ${L} min and the quiz you plan (3 questions, about 6 min) come to about ${L + 6} min, over this subject's 15 min/day. Cut an idea rather than compress the sentences.`,
  );

  // The human output marks the share too.
  const share = await lc.cli(['lesson', 'revise', id, '--file', lc.file('lesson.json', lessonFor(3))], TUTOR);
  expect(share.stdout).toContain(`day: lesson ${L} + quiz 6 (share) = ${L + 6} of 15 min`);

  // The real quiz is short: the day fits, and the quiz submit says so with its real total.
  await activity(id, {active_seconds: 30});
  await lc.j(['finish', id]);
  const quiz = await submitQuiz(lc, subject, run, quizOf(id, 2));
  expect(quiz.code).toBe(0);
  expect(quiz.json.learner_estimate.minutes).toBe(4);
  const lessonShown = quiz.json.day_budget.lesson_minutes as number;
  expect(quiz.json.day_budget).toEqual({minutes_per_day: 15, lesson_minutes: lessonShown, quiz_minutes: 4, quiz_from: 'written', total_minutes: lessonShown + 4, over: false, calibrated: true});
  expect(lessonShown + 4).toBeLessThanOrEqual(15);
  expect(dayWarnings(quiz.json)).toEqual([]);
  const quizId = quiz.json.quiz.id as string;

  // Revised longer, the day is over and warned about.
  const long = await lc.j(['quiz', 'revise', quizId, '--file', lc.file('quiz.json', quizOf(id, 3))], TUTOR);
  expect(long.code).toBe(0);
  expect(long.json.day_budget).toMatchObject({quiz_minutes: 6, quiz_from: 'written', total_minutes: lessonShown + 6, over: lessonShown + 6 > 15, calibrated: true});
  expect(lessonShown + 6).toBeGreaterThan(15);
  expect(dayWarnings(long.json)).toEqual([
    `for this learner, the lesson about ${lessonShown} min and the quiz about 6 min come to about ${lessonShown + 6} min, over this subject's 15 min/day. Cut an idea rather than compress the sentences.`,
  ]);

  // And short again: the revise recomputes, and the human output prints the day.
  const short = await lc.cli(['quiz', 'revise', quizId, '--file', lc.file('quiz.json', quizOf(id, 2))], TUTOR);
  expect(short.code).toBe(0);
  expect(short.stdout).toContain(`day: lesson ${lessonShown} + quiz 4 = ${lessonShown + 4} of 15 min`);
  expect(short.stdout).not.toContain('warning: for this learner');

  // Asking for the day again returns it as it was: no day_budget.
  const again = await submitQuiz(lc, subject, run, quizOf(id, 2));
  expect(again.json).toMatchObject({existing: true, day_budget: null});
  const lessonAgain = await submitLesson(lc, subject, run, lessonFor(3));
  expect(lessonAgain.json).toMatchObject({existing: true, day_budget: null});
});

test('uncalibrated, day_budget is given but never over', async () => {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, lessonFor(0));
  expect(lesson.json.day_budget).toMatchObject({quiz_from: 'share', calibrated: false, over: false});
  const planned = await lc.j(['lesson', 'revise', lesson.json.lesson.id, '--quiz-items', '30', '--file', lc.file('lesson.json', lessonFor(0))], TUTOR);
  expect(planned.json.day_budget).toMatchObject({quiz_minutes: 23, quiz_from: 'planned', calibrated: false, over: false});
  expect(dayWarnings(planned.json)).toEqual([]);
});

test('a bad --quiz-items is refused', async () => {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  for (const bad of ['0', '-1', 'two', '1.5']) {
    const refused = await lc.j(['lesson', 'submit', subject, '--day', lc.ctx().today(), '--run', run, '--quiz-items', bad, '--file', lc.file('lesson.json', lessonFor(0))], TUTOR);
    expect({bad, code: refused.code}).toEqual({bad, code: 2});
  }
  expect((await lc.j(['lessons'])).json.lessons).toEqual([]);
  const id = (await submitLesson(lc, subject, run, lessonFor(0))).json.lesson.id as string;
  const revise = await fetch(`${lc.url}/api/lessons/${id}`, {
    method: 'PUT',
    headers: {authorization: `Bearer ${lc.token('agent:tutor')}`, 'content-type': 'application/json'},
    body: JSON.stringify({lesson: lessonFor(0), quiz_items: 0}),
  });
  expect(revise.status).toBe(400);
});
