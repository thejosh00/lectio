/**
 * #16: a concept missed in a finished checkup is due, first in the day's reviews and in
 * practice, until a quiz or practice asks it again. Its memory and every measure stay as they
 * were: only what is asked next changes.
 */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import {answerQ, ownershipLesson, rustSubject, startRun, submitLesson, submitQuiz} from '../helpers/fixtures.ts';
import {startInstance, type Instance} from '../helpers/instance.ts';

let lc: Instance;
beforeEach(async () => {
  lc = await startInstance({settings: {exam_min_age_days: '1'}});
});
afterEach(async () => {
  await lc.stop();
});

const TUTOR = {as: 'agent:tutor'};
const EXAMINER = {as: 'agent:examiner'};
const KEYS = ['stack-vs-heap', 'ownership', 'moves'];
const asking = (key: string, prompt: string) => ({type: 'short_text', aim: 'recall', difficulty: 1, concepts: [key], prompt, body: {accept: ['yes']}, explanation: 'Yes.'});

const subjectContext = async () => (await lc.j(['context'], TUTOR)).json.subjects[0];
const subjectToday = async () => (await lc.j(['today'])).json.subjects[0];
const practice = async (subject: string) =>
  ((await (await fetch(`${lc.url}/api/practice`, {method: 'POST', headers: {authorization: `Bearer ${lc.token('you')}`, 'content-type': 'application/json'}, body: JSON.stringify({subject})})).json()) as any).practice[0];
const memoryRows = () => lc.db.query('SELECT * FROM concept_memory ORDER BY concept_id').all();

/** Three concepts taught and answered right on day one; the next day, a checkup on all three, unanswered. */
async function checkupReady() {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, ownershipLesson({
    concepts: KEYS.map(key => ({key, role: 'new'})),
    blocks: [{type: 'markdown', approach: 'explanation', concepts: KEYS, body: {md: 'Stack, heap, owners and moves.'}}],
    questions: [],
  }));
  expect(lesson.code).toBe(0);
  const quiz = await submitQuiz(lc, subject, run, {lesson: lesson.json.lesson.id, rationale: 'New today.', items: KEYS.map(key => ({role: 'new', question: asking(key, `Is ${key} so?`)}))});
  expect(quiz.code).toBe(0);
  await lc.j(['finish', lesson.json.lesson.id]);
  for (const id of quiz.json.question_ids as string[]) await answerQ(lc, {question: id, quiz: quiz.json.quiz.id, answer: 'yes', confidence: 'sure'});
  await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Day one.'], TUTOR);
  lc.advance({days: 1});
  const examRun = (await lc.j(['run', 'start'], EXAMINER)).json.run.id as string;
  expect((await lc.j(['exam', 'start', subject, '--run', examRun], EXAMINER)).code).toBe(0);
  const exam = await lc.j(['exam', 'submit', subject, '--run', examRun, '--file', lc.file('exam.json', {items: KEYS.map(key => ({question: {...asking(key, `Checkup: ${key}?`), aim: 'apply'}}))})], EXAMINER);
  expect(exam.code).toBe(0);
  const questions = Object.fromEntries(KEYS.map((key, i) => [key, (exam.json.question_ids as string[])[i]!]));
  const reviews = Object.fromEntries(KEYS.map((key, i) => [key, (quiz.json.question_ids as string[])[i]!]));
  return {subject, exam: exam.json.quiz.id as string, questions, reviews};
}

/** `moves` missed, `ownership` right by a guess, `stack-vs-heap` right. */
async function takeCheckup(c: Awaited<ReturnType<typeof checkupReady>>) {
  await answerQ(lc, {question: c.questions['stack-vs-heap']!, quiz: c.exam, answer: 'yes', confidence: 'sure'});
  await answerQ(lc, {question: c.questions['ownership']!, quiz: c.exam, answer: 'yes', confidence: 'guess'});
  return answerQ(lc, {question: c.questions['moves']!, quiz: c.exam, answer: 'no', confidence: 'sure'});
}

test('a finished checkup puts what it missed in today and in practice, until practice asks it; memory does not move', async () => {
  const c = await checkupReady();
  const before = await subjectContext();
  expect(before.review_load).toMatchObject({due: 0, today: [], checkup_missed: []});
  const memory = memoryRows();
  await takeCheckup(c);

  const after = await subjectContext();
  expect(after.review_load).toMatchObject({due: 2, today: ['ownership', 'moves'], checkup_missed: ['ownership', 'moves'], put_off: 0});
  // The memory model's own view stays: not due, the same recall and stability.
  expect(memoryRows()).toEqual(memory);
  expect(after.concepts).toEqual(before.concepts);
  expect(after.measures.memory).toEqual(before.measures.memory);
  expect(await subjectToday()).toMatchObject({practice_due: 2, checkup_missed: 2});
  expect((await lc.cli(['today'])).stdout).toContain('practice: 2 reviews today (2 missed in a checkup)');

  const quiz = (await practice(c.subject)).quiz;
  const items = (lc.db.query('SELECT question_id FROM quiz_items WHERE quiz_id = ? ORDER BY position').all(quiz.id) as Array<{question_id: string}>).map(i => i.question_id);
  expect(items).toEqual([c.reviews['ownership']!, c.reviews['moves']!]);
  // Waiting in practice, they are in the quiz; still named as missed.
  expect((await subjectContext()).review_load).toMatchObject({today: [], in_quiz: 2, checkup_missed: ['ownership', 'moves']});

  // An answer clears its concept, right or wrong.
  lc.advance({minutes: 1});
  await answerQ(lc, {question: items[0]!, quiz: quiz.id, answer: 'yes'});
  expect((await subjectContext()).review_load.checkup_missed).toEqual(['moves']);
  await answerQ(lc, {question: items[1]!, quiz: quiz.id, answer: 'no'});
  expect((await subjectContext()).review_load.checkup_missed).toEqual([]);
  expect((await subjectToday()).checkup_missed).toBe(0);
});

test('a daily quiz clears a miss too, and a disputed miss is no miss', async () => {
  const c = await checkupReady();
  const missed = await takeCheckup(c);
  await lc.j(['dispute', missed.attempt.id]);
  expect((await subjectContext()).review_load.checkup_missed).toEqual(['ownership']);
  const run = await startRun(lc);
  const quiz = await submitQuiz(lc, c.subject, run, {rationale: 'What the checkup missed.', items: [{role: 'review', existing: c.reviews['ownership']}]});
  expect(quiz.code).toBe(0);
  expect((await subjectContext()).review_load).toMatchObject({in_quiz: 1, today: [], checkup_missed: ['ownership']});
  lc.advance({minutes: 1});
  await answerQ(lc, {question: c.reviews['ownership']!, quiz: quiz.json.quiz.id, answer: 'yes'});
  expect((await subjectContext()).review_load.checkup_missed).toEqual([]);
});

test('an unfinished checkup marks nothing, and neither does one that expired half answered', async () => {
  const c = await checkupReady();
  await answerQ(lc, {question: c.questions['moves']!, quiz: c.exam, answer: 'no'});
  expect((await subjectContext()).review_load).toMatchObject({due: 0, checkup_missed: []});
  expect((await subjectToday()).checkup_missed).toBe(0);
  lc.advance({days: 5});
  await lc.cli(['today']);
  expect((await subjectContext()).review_load.checkup_missed).toEqual([]);
});
