/**
 * M31: the chat reaches the tutor. A chat shows in the next run's context with its concepts and
 * every message; a reply marked wrong is a flag the tutor answers, which the learner and the chat
 * both see; and the `chats` measure counts it all without moving any other measure.
 */
import {afterEach, beforeEach, expect, test} from 'bun:test';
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

const TUTOR = {as: 'agent:tutor'};

/** Monday: the tutor's run writes the lesson and finishes; the learner reads it. */
async function monday() {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, ownershipLesson());
  const lessonId = lesson.json.lesson.id as string;
  const quiz = await submitQuiz(lc, subject, run, ownershipQuiz(lessonId));
  expect((await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Monday.'], TUTOR)).code).toBe(0);
  lc.advance({hours: 1});
  return {subject, lessonId, quizId: quiz.json.quiz.id as string, questionIds: quiz.json.question_ids as string[]};
}

const react = (chat: string, seq: number, kind: string) =>
  fetch(`${lc.url}/api/chats/${chat}/messages/${seq}/react`, {method: 'POST', headers: {authorization: `Bearer ${lc.token('you')}`, 'content-type': 'application/json'}, body: JSON.stringify({kind})}).then(r => r.json() as Promise<any>);

test("a chat on Monday reaches Tuesday's run, with its concepts and every message, and not the run after", async () => {
  const {lessonId} = await monday();
  const chat = (await lc.j(['chat', 'lesson', lessonId, 'so a move copies the pointer?'])).json.chat.id as string;
  lc.advance({days: 1});

  const run = await startRun(lc);
  const context = (await lc.j(['context'], TUTOR)).json;
  expect(context.chats_since_last_run).toHaveLength(1);
  expect(context.chats_since_last_run[0]).toMatchObject({
    id: chat,
    target: 'lesson',
    lesson_id: lessonId,
    about: 'Ownership: who frees the memory',
    concepts: ['ownership'],
    messages: [
      {seq: 1, role: 'learner', text: 'so a move copies the pointer?', reaction: null, flag_id: null},
      {seq: 2, role: 'tutor', text: 'What do you think a move does?', error: null},
    ],
  });
  expect((await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Tuesday.'], TUTOR)).code).toBe(0);

  lc.advance({days: 1});
  await startRun(lc);
  expect((await lc.j(['context'], TUTOR)).json.chats_since_last_run).toEqual([]);
});

test('a reply marked wrong is a flag the tutor answers; the learner sees the answer under the reply, and the chat reads it next turn', async () => {
  const {lessonId} = await monday();
  const chat = (await lc.j(['chat', 'lesson', lessonId, 'so a move copies the pointer?'])).json.chat.id as string;
  expect((await lc.j(['due'], TUTOR)).json.due).toBe(false);

  const marked = await react(chat, 2, 'wrong');
  expect(marked.message.flag).toMatchObject({reply: null, resolved: null});
  // It wakes the tutor, like any flag.
  expect((await lc.j(['due'], TUTOR)).json.due).toBe(true);
  const run = await startRun(lc);
  const flags = (await lc.j(['context'], TUTOR)).json.unresolved_flags;
  expect(flags).toHaveLength(1);
  expect(flags[0]).toMatchObject({target: 'chat', target_id: chat, kind: 'wrong', about: {chat_id: chat, seq: 2, learner_asked: 'so a move copies the pointer?', reply: 'What do you think a move does?'}});
  expect(flags[0].subject_id).toBeTruthy();

  expect((await lc.j(['reply', flags[0].id, '--body', 'A move copies the pointer, length and capacity, then s1 is no longer usable.', '--resolved', 'fixed'], TUTOR)).code).toBe(0);
  const shown = (await lc.j(['chat', 'show', chat])).json.chat.messages[1];
  expect(shown.flag).toMatchObject({reply: 'A move copies the pointer, length and capacity, then s1 is no longer usable.', resolved: 'fixed'});
  const today = (await lc.j(['today'])).json;
  expect(today.replies.map((r: {target: string}) => r.target)).toContain('chat');

  await lc.j(['chat', '--continue', chat, 'ok, thanks']);
  expect(fake.stdin()).toContain("What do you think a move does?\n\n(The learner marked this reply wrong. The tutor's answer to that: A move copies the pointer");
  expect((await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Answered.'], TUTOR)).code).toBe(0);
});

test('taken back before the tutor answers, the flag goes; a chat is flagged only from the chat', async () => {
  const {lessonId} = await monday();
  const chat = (await lc.j(['chat', 'lesson', lessonId, 'hi'])).json.chat.id as string;
  await react(chat, 2, 'wrong');
  expect((await react(chat, 2, 'helpful')).message).toMatchObject({reaction: 'helpful', flag: null});
  await startRun(lc);
  expect((await lc.j(['context'], TUTOR)).json.unresolved_flags).toEqual([]);
  const direct = await fetch(`${lc.url}/api/feedback`, {method: 'POST', headers: {authorization: `Bearer ${lc.token('you')}`, 'content-type': 'application/json'}, body: JSON.stringify({target: 'chat', target_id: chat, kind: 'wrong'})});
  expect(direct.status).toBe(400);
});

test('the chats measure counts chats, turns and wrong replies by concept, and moves no other measure', async () => {
  const {subject, lessonId, quizId, questionIds} = await monday();
  await lc.j(['finish', lessonId]);
  for (const id of questionIds) await answerQ(lc, {question: id, quiz: quizId, answer: 'owner'});
  const progress = async () => (await lc.j(['progress', '--subject', subject])).json.progress;
  const before = await progress();
  expect(before.chats).toMatchObject({chats: 0, turns: 0, wrong_replies: 0, by_concept: [], after_chat: {n: 0}, without_chat: {n: 0}});

  const chat = (await lc.j(['chat', 'lesson', lessonId, 'one'])).json.chat.id as string;
  await lc.j(['chat', '--continue', chat, 'two']);
  await react(chat, 4, 'wrong');
  await lc.j(['chat', 'answer', (lc.db.query('SELECT id FROM attempts WHERE question_id = ?').get(questionIds[0]!) as {id: string}).id, 'three']);
  const after = await progress();
  expect(after.chats).toMatchObject({chats: 2, turns: 3, wrong_replies: 1, by_concept: [{key: 'ownership', chats: 2, turns: 3}]});

  const {chats: _before, ...restBefore} = before;
  const {chats: _after, ...restAfter} = after;
  expect(restAfter).toEqual(restBefore);
});
