/**
 * M30: what the chat sees. Beside the lesson or the answered question: the learner notes, the
 * concepts with how they stand in memory, recent misses on them, and the syllabus. The whole text
 * for a fixed lesson and answer is a saved snapshot, so any change to what the model reads shows
 * up in review.
 */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import {LEARNER_SCOPE, setNote} from '../../src/db/notes.ts';
import {fakeClaude} from '../helpers/fakeClaude.ts';
import {answerQ, ownershipLesson, ownershipQuiz, rustSubject, startRun, submitLesson, submitQuiz} from '../helpers/fixtures.ts';
import {startInstance, type Instance} from '../helpers/instance.ts';

let lc: Instance;
let fake: ReturnType<typeof fakeClaude>;
beforeEach(async () => {
  lc = await startInstance();
  fake = fakeClaude(lc);
});
afterEach(async () => {
  await lc.stop();
});

/** A day of learning: the lesson read, its check missed, the quiz answered, two days later a review missed. */
async function aDay() {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, ownershipLesson());
  const lessonId = lesson.json.lesson.id as string;
  const inline = lesson.json.question_ids.q1 as string;
  const tutor = lc.ctx('agent:tutor');
  tutor.write(() => setNote(tutor, LEARNER_SCOPE, '- Learns best from a worked example first.\n- Rushes multiple choice; slow them down.', 'first notes'));
  await answerQ(lc, {question: inline, lesson: lessonId, answer: 'a'});
  await lc.j(['finish', lessonId]);
  const quiz = await submitQuiz(lc, subject, run, ownershipQuiz(lessonId, inline));
  const [shortText, choice] = quiz.json.question_ids as string[];
  await answerQ(lc, {question: shortText, quiz: quiz.json.quiz.id, answer: 'the boss'});
  const wrong = await answerQ(lc, {question: choice, quiz: quiz.json.quiz.id, answer: 'gc'});
  return {subject, lessonId, wrongAttempt: wrong.attempt.id as string};
}

test('a chat on an answer sees the notes, the concepts in memory, other recent misses and the syllabus, exactly as saved', async () => {
  const {wrongAttempt} = await aDay();
  lc.advance({hours: 2});
  expect((await lc.j(['chat', 'answer', wrongAttempt, 'why not the garbage collector?'])).code).toBe(0);
  const stdin = fake.stdin();
  expect(stdin).toContain("## How this learner learns (the tutor's notes)\n- Learns best from a worked example first.");
  expect(stdin).toContain('- Ownership: Every value has exactly one owner (');
  // The misses: the inline check and the short answer, not the answer being talked about.
  expect(stdin).toContain('## What they recently got wrong on these concepts');
  expect(stdin).toContain('Their answer: the boss.');
  expect(stdin).toContain('After `let s2 = s1;`, what happens if you use `s1`?\n  Their answer: a.');
  expect(stdin.split('## What they recently got wrong')[1]!.split('##')[0]).not.toContain('When is a `String` freed?');
  expect(stdin).toContain('## The syllabus, in order\n- Stack and heap (not taught yet)\n- Ownership\n- Moves (not taught yet)\n- Borrowing (not taught yet)');
  expect(stdin).toMatchSnapshot();
});

test('a chat on a lesson sees the same, for the lesson\'s concepts, exactly as saved', async () => {
  const {lessonId} = await aDay();
  expect((await lc.j(['chat', 'lesson', lessonId, 'I still mix up moves and copies'])).code).toBe(0);
  expect(fake.stdin()).toMatchSnapshot();
});

test('misses older than 30 days, and right answers, stay out', async () => {
  const {lessonId} = await aDay();
  lc.advance({days: 31});
  expect((await lc.j(['chat', 'lesson', lessonId, 'hello again'])).code).toBe(0);
  expect(fake.stdin()).not.toContain('## What they recently got wrong');
  expect(fake.stdin()).toContain('## The concepts, and how they stand with this learner');
  expect(fake.stdin()).toMatch(/- Ownership: Every value has exactly one owner \(last met 2026-09-12; about \d+% likely to recall it today\)/);
});
