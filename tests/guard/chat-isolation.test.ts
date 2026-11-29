/**
 * I27 (M30, PLAN.md §20): what the chat's model never reads. It sees one lesson or one answered
 * question and what bears on it; never a checkup (open or finished), a question not yet answered,
 * another subject, the tutor's playbook or subject plan, or an experiment and its other arm.
 * Each probe plants a marker where the chat must not look, and reads the whole stdin for it.
 */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import {PLAYBOOK_SCOPE} from '../../src/db/playbook.ts';
import {setNote, subjectScope} from '../../src/db/notes.ts';
import {fakeClaude} from '../helpers/fakeClaude.ts';
import {answerQ, ownershipLesson, rustSubject, startRun, submitLesson} from '../helpers/fixtures.ts';
import {startInstance, type Instance} from '../helpers/instance.ts';

let lc: Instance;
let fake: ReturnType<typeof fakeClaude>;
beforeEach(async () => {
  lc = await startInstance({settings: {exam_min_age_days: '0'}});
  fake = fakeClaude(lc);
});
afterEach(async () => {
  await lc.stop();
});

const KEYS = ['stack-vs-heap', 'ownership', 'moves'];
const EXAMINER = {as: 'agent:examiner'};

/** A lesson on three concepts with a two-arm experiment and an inline check, finished. */
async function setUp() {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const base = ownershipLesson();
  const lesson = await submitLesson(lc, subject, run, {
    ...base,
    concepts: KEYS.map(key => ({key, role: 'new'})),
    experiment: {name: 'experiment_marker', arms: {a: 'ARM-A-MARKER description', b: 'ARM-B-MARKER description'}},
    blocks: [
      {type: 'markdown', approach: 'explanation', concepts: KEYS, body: {md: 'SHARED: stack, heap, owners and moves.'}},
      {type: 'markdown', approach: 'worked_example', concepts: ['ownership'], arm: 'a', body: {md: 'ARM-A-BLOCK-MARKER'}},
      {type: 'markdown', approach: 'problem_first', concepts: ['ownership'], arm: 'b', body: {md: 'ARM-B-BLOCK-MARKER'}},
      {type: 'question', approach: 'retrieval', concepts: ['ownership'], body: {ref: 'q1'}},
    ],
    questions: base.questions.map(q => ({...q, prompt: `UNANSWERED-INLINE-MARKER ${q.prompt}`})),
  });
  expect(lesson.code).toBe(0);
  const lessonId = lesson.json.lesson.id as string;
  await lc.j(['finish', lessonId]);
  const tutor = lc.ctx('agent:tutor');
  tutor.write(() => {
    setNote(tutor, PLAYBOOK_SCOPE, 'PLAYBOOK-MARKER: how the tutor teaches.', 'probe');
    setNote(tutor, subjectScope(subject), 'SUBJECT-PLAN-MARKER: what comes next.', 'probe');
  });
  return {subject, lessonId};
}

async function finishedCheckup(subject: string) {
  const run = (await lc.j(['run', 'start'], EXAMINER)).json.run.id as string;
  expect((await lc.j(['exam', 'start', subject, '--run', run], EXAMINER)).code).toBe(0);
  const items = KEYS.map(key => ({question: {type: 'short_text', aim: 'apply', difficulty: 3, concepts: [key], prompt: `CHECKUP-MARKER about ${key}?`, body: {accept: ['yes']}, explanation: 'x'}}));
  const exam = await lc.j(['exam', 'submit', subject, '--run', run, '--file', lc.file('exam.json', {rationale: 'probe', items})], EXAMINER);
  expect(exam.code).toBe(0);
  // Every answer wrong, so each would be a "recent miss" if the chat looked at checkups.
  for (const id of exam.json.question_ids) await answerQ(lc, {question: id, quiz: exam.json.quiz.id, answer: 'no'});
  return exam.json.question_ids as string[];
}

test('the chat never reads a checkup, an unanswered question, the playbook, the subject plan, or an experiment', async () => {
  const {subject, lessonId} = await setUp();
  await finishedCheckup(subject);
  // Another subject, with its own lesson.
  const other = (await lc.j(['subject', 'add', 'Sailing', '--goal', 'sail alone'])).json.subject.id as string;
  await lc.j(['concepts', 'upsert', other, '--file', lc.file('c.json', [{key: 'tacking', title: 'Tacking', summary: 'OTHER-SUBJECT-MARKER', prereqs: [], position: 1}])], {as: 'agent:tutor'});

  const chat = await lc.j(['chat', 'lesson', lessonId, 'probe']);
  expect(chat.code).toBe(0);
  const stdin = fake.stdin();
  expect(stdin).toContain('SHARED: stack, heap, owners and moves.');
  for (const marker of ['CHECKUP-MARKER', 'UNANSWERED-INLINE-MARKER', 'PLAYBOOK-MARKER', 'SUBJECT-PLAN-MARKER', 'experiment_marker', 'ARM-A-MARKER', 'ARM-B-MARKER', 'OTHER-SUBJECT-MARKER', 'Sailing']) {
    expect(stdin).not.toContain(marker);
  }
  // Exactly one arm's block: the one the learner was shown.
  expect([stdin.includes('ARM-A-BLOCK-MARKER'), stdin.includes('ARM-B-BLOCK-MARKER')].filter(Boolean)).toHaveLength(1);
});

test('a checkup question, open or finished, is refused, and so is everything while one is open', async () => {
  const {subject, lessonId} = await setUp();
  const [first] = await finishedCheckup(subject);
  const attempt = lc.db.query('SELECT id FROM attempts WHERE question_id = ?').get(first!) as {id: string};
  const refused = await lc.j(['chat', 'answer', attempt.id, 'why?']);
  expect(refused.code).toBe(2);
  expect(refused.json.error).toContain('checkup');

  lc.db.query("UPDATE quizzes SET state = 'open', finished = NULL WHERE kind = 'exam'").run();
  for (const args of [['chat', 'lesson', lessonId, 'hi'], ['chat', 'answer', attempt.id, 'hi']]) {
    const result = await lc.j(args);
    expect(result.code).toBe(2);
  }
  const chats = (await lc.j(['chat', 'lesson', lessonId, 'hi'])).json;
  expect(chats.error).toContain('finish the checkup first');
});

test('only the learner writes a chat; the examiner reads none', async () => {
  const {lessonId} = await setUp();
  const id = (await lc.j(['chat', 'lesson', lessonId, 'hi'])).json.chat.id as string;
  for (const actor of ['agent:tutor', 'agent:builder', 'agent:examiner']) {
    expect((await lc.j(['chat', '--continue', id, 'hi'], {as: actor})).code).toBe(2);
  }
  for (const path of ['/api/chats', `/api/chats/${id}`]) {
    const response = await fetch(`${lc.url}${path}`, {headers: {authorization: `Bearer ${lc.token('agent:examiner')}`}});
    expect(response.status).toBe(403);
  }
});
