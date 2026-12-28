/**
 * #12: a review load that fits the day. When more concepts are due than a subject's minutes
 * hold, the lowest recall come back today and the rest are put off: practice offers today's
 * and then says the day is done, a waiting quiz and a written lesson use the same room, and
 * the tutor's context reports the load.
 */
import {afterEach, expect, test} from 'bun:test';
import {answerQ, startRun, submitLesson, submitQuiz} from '../helpers/fixtures.ts';
import {startInstance, type Instance} from '../helpers/instance.ts';

const TUTOR = {as: 'agent:tutor'};
const KEYS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'];
const instances: Instance[] = [];
afterEach(async () => {
  for (const lc of instances.splice(0)) await lc.stop();
});

const knotQuestion = (key: string) => ({
  type: 'short_text',
  aim: 'recall',
  difficulty: 1,
  concepts: [key],
  prompt: `Which knot is ${key}?`,
  body: {accept: [key]},
  explanation: `It is ${key}.`,
});

function knotLesson(keys: string[], words = 30) {
  return {
    title: `Knots: ${keys.join(', ')}`,
    objectives: ['Tie each knot'],
    estimated_minutes: 4,
    rationale: 'The first knots.',
    sources: [{title: 'A knot book', url: 'https://example.com/knots'}],
    concepts: keys.map(key => ({key, role: 'new'})),
    blocks: [
      ...keys.map(key => ({type: 'markdown', approach: 'explanation', concepts: [key], body: {md: `The knot ${key}: ${'over and under, then pull it tight. '.repeat(Math.ceil(words / 7))}`}})),
      {type: 'question', approach: 'retrieval', concepts: [keys[0]!], body: {ref: 'q1'}},
    ],
    questions: [{ref: 'q1', ...knotQuestion(keys[0]!), prompt: `Name the knot ${keys[0]} again.`}],
  };
}

const practice = async (lc: Instance, body: Record<string, unknown> = {}) => {
  const response = await fetch(`${lc.url}/api/practice`, {method: 'POST', headers: {authorization: `Bearer ${lc.token('you')}`, 'content-type': 'application/json'}, body: JSON.stringify(body)});
  return (await response.json()) as any;
};

const keysOf = (lc: Instance, quizId: string) =>
  (
    lc.db
      .query('SELECT c.key FROM quiz_items qi JOIN question_concepts qc ON qc.question_id = qi.question_id JOIN concepts c ON c.id = qc.concept_id WHERE qi.quiz_id = ? ORDER BY qi.position')
      .all(quizId) as Array<{key: string}>
  ).map(r => r.key);

/**
 * A subject of 5 minutes a day with six concepts learned on day one, each answered in 30 s:
 * k6 missed, k5 guessed, the rest right. Four days on all six are due, and with a lesson
 * still to come the day holds four answers.
 */
async function overloaded() {
  const lc = await startInstance();
  instances.push(lc);
  const added = await lc.j(['subject', 'add', 'Knots', '--goal', 'tie the common knots', '--minutes', '5', '--days', 'daily']);
  expect(added.code).toBe(0);
  const subject = added.json.subject.id as string;
  const concepts = [...KEYS, 'k7'].map((key, i) => ({key, title: `Knot ${key}`, summary: `How to tie ${key}`, prereqs: [], position: i + 1}));
  expect((await lc.j(['concepts', 'upsert', subject, '--file', lc.file('concepts.json', concepts)], TUTOR)).code).toBe(0);
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, knotLesson(KEYS));
  expect(lesson.code).toBe(0);
  const quiz = await submitQuiz(lc, subject, run, {lesson: lesson.json.lesson.id, rationale: 'Six knots, new today.', items: KEYS.map(key => ({role: 'new', question: knotQuestion(key)}))});
  expect(quiz.code).toBe(0);
  const questions = Object.fromEntries(KEYS.map((key, i) => [key, (quiz.json.question_ids as string[])[i]!]));
  await lc.j(['finish', lesson.json.lesson.id]);
  for (const key of KEYS) {
    lc.advance({minutes: 1});
    await answerQ(lc, {question: questions[key], quiz: quiz.json.quiz.id, seconds: 30, answer: key === 'k6' ? 'a bow' : key, confidence: key === 'k5' ? 'guess' : 'sure'});
  }
  await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Taught.'], TUTOR);
  lc.advance({days: 4});
  return {lc, subject, questions};
}

const subjectToday = async (lc: Instance) => (await lc.j(['today'])).json.subjects[0];
const loadOf = async (lc: Instance) => (await lc.j(['context'], TUTOR)).json.subjects[0].review_load;

test("more due than fit: today's reviews are the lowest recall, practice offers those, then the day is done", async () => {
  const {lc, subject} = await overloaded();
  const today = await subjectToday(lc);
  expect(today.practice_due).toBe(4);
  expect(today.reviews).toEqual({due: 6, put_off: 2, in_quiz: 0, answered_today: 0, room: 4});
  expect((await lc.j(['today'])).json.practice_due).toBe(4);
  expect((await lc.cli(['today'])).stdout).toContain(`practice: 4 reviews today (2 put off) — lectio practice --subject ${subject}`);

  // The tutor reads the same load: the missed one first, then the guessed one, then by position.
  const load = await loadOf(lc);
  expect(load).toEqual({
    due: 6, minutes: 2, lesson_minutes: 3, lesson_from: 'share', seconds_per_question: 30, room: 4, answered_today: 0, waiting: 0, in_quiz: 0,
    today: ['k6', 'k5', 'k1', 'k2'], checkup_missed: [], put_off: 2, practice_days: [],
  });

  // Practice holds exactly today's concepts, in that order.
  const started = await practice(lc, {subject});
  expect(started.put_off).toBe(2);
  expect(started.practice[0]).toMatchObject({existing: false, due: 6, today: 4, put_off: 2});
  const quizId = started.practice[0].quiz.id as string;
  expect(started.practice[0].quiz.rationale).toBe('4 reviews for today; 2 put off');
  expect(keysOf(lc, quizId)).toEqual(['k6', 'k5', 'k1', 'k2']);
  // While it waits, its concepts are in the quiz: neither offered again nor put off.
  expect((await subjectToday(lc)).reviews).toEqual({due: 6, put_off: 2, in_quiz: 4, answered_today: 0, room: 4});
  expect((await subjectToday(lc)).practice_due).toBe(0);
  expect((await lc.cli(['today'])).stdout).toContain("reviews: today's are in the quiz (2 put off to another day)");
  expect((await practice(lc, {subject})).practice[0]).toMatchObject({existing: true, quiz: {id: quizId}});

  for (const key of keysOf(lc, quizId)) {
    lc.advance({minutes: 1});
    const question = (lc.db.query('SELECT qi.question_id FROM quiz_items qi JOIN question_concepts qc ON qc.question_id = qi.question_id JOIN concepts c ON c.id = qc.concept_id WHERE qi.quiz_id = ? AND c.key = ?').get(quizId, key) as {question_id: string}).question_id;
    await answerQ(lc, {question, quiz: quizId, seconds: 30, answer: key});
  }

  // The day's room is used: the two left are put off, and practice says so.
  const after = await subjectToday(lc);
  expect(after.practice_due).toBe(0);
  expect(after.reviews).toEqual({due: 2, put_off: 2, in_quiz: 0, answered_today: 4, room: 4});
  const again = await practice(lc, {subject});
  expect(again.practice[0]).toMatchObject({quiz: null, due: 2, today: 0, put_off: 2});
  expect((await lc.cli(['practice'])).stdout).toContain("That's today's reviews done. 2 put off to another day.");
  expect((await lc.cli(['today'])).stdout).toContain('reviews: done for today (2 put off to another day)');
  expect(lc.db.query("SELECT COUNT(*) AS n FROM quizzes WHERE kind = 'practice'").get()).toEqual({n: 1});
  const done = await loadOf(lc);
  expect(done).toMatchObject({due: 2, answered_today: 4, today: [], put_off: 2});
  expect(done.practice_days).toEqual([{day: lc.ctx().today(), answers: 4, minutes: 2}]);

  // The next day the put-off ones come first.
  const yesterday = lc.ctx().today();
  lc.advance({days: 1});
  const next = await loadOf(lc);
  expect(next.today.slice(0, 2)).toEqual(['k3', 'k4']);
  expect(next).toMatchObject({answered_today: 0, put_off: 0});
  expect(next.practice_days).toEqual([{day: yesterday, answers: 4, minutes: 2}]);
  expect(keysOf(lc, (await practice(lc, {subject})).practice[0].quiz.id).slice(0, 2)).toEqual(['k3', 'k4']);
});

test('a waiting daily quiz takes room, and the due concepts it asks are in the quiz', async () => {
  const {lc, subject, questions} = await overloaded();
  const run = await startRun(lc);
  const quiz = await submitQuiz(lc, subject, run, {rationale: 'The two weakest, and one more.', items: ['k6', 'k5', 'k1'].map(key => ({role: 'review', existing: questions[key]}))});
  expect(quiz.code).toBe(0);
  // Room for 4: the quiz's 3 questions wait, so one more review fits; it is the lowest recall not in the quiz.
  expect(await loadOf(lc)).toMatchObject({due: 6, room: 4, waiting: 3, in_quiz: 3, today: ['k2'], put_off: 2});
  const today = await subjectToday(lc);
  expect(today.practice_due).toBe(1);
  expect(today.reviews).toEqual({due: 6, put_off: 2, in_quiz: 3, answered_today: 0, room: 4});
  expect(keysOf(lc, (await practice(lc, {subject})).practice[0].quiz.id)).toEqual(['k2']);
  // An answer in the quiz moves from waiting to answered: the room it uses is the same.
  await answerQ(lc, {question: questions['k6'], quiz: quiz.json.quiz.id, seconds: 30, answer: 'k6'});
  expect(await loadOf(lc)).toMatchObject({due: 5, room: 4, waiting: 3, answered_today: 1, in_quiz: 3, today: [], put_off: 2});
});

test('a written lesson shrinks the room; a skipped one does not', async () => {
  const {lc, subject} = await overloaded();
  // No lesson yet, one coming: its share of the day stands in.
  expect(await loadOf(lc)).toMatchObject({lesson_from: 'share', lesson_minutes: 3, minutes: 2, room: 4});
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, knotLesson(['k7'], 550));
  expect(lesson.code).toBe(0);
  const written = await loadOf(lc);
  expect(written.lesson_from).toBe('written');
  // A 4 minute lesson leaves 1 of the 5: two answers at 30 s, so the floor of 3 holds.
  expect(written).toMatchObject({lesson_minutes: 4, minutes: 1, room: 3, today: ['k6', 'k5', 'k1'], put_off: 3});
  expect((await subjectToday(lc)).reviews).toMatchObject({room: 3, put_off: 3});

  expect((await lc.j(['skip', lesson.json.lesson.id, '--reason', 'not_now'])).code).toBe(0);
  const skipped = await loadOf(lc);
  expect(skipped).toMatchObject({lesson_from: 'none', lesson_minutes: 0, minutes: 5, room: 10, put_off: 0});
  expect(skipped.today).toEqual(['k6', 'k5', 'k1', 'k2', 'k3', 'k4']);
  expect((await subjectToday(lc)).practice_due).toBe(6);
});
