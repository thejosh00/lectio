/**
 * M28: the chat runs. A turn starts `claude -p` with nothing to act with, sends the lesson or the
 * answered question with the transcript on stdin, and keeps what came back. A fake `claude`
 * (tests/helpers/fake-claude.sh) stands in, and records how it was run.
 */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import {copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setSetting} from '../../src/db/settings.ts';
import {chatLimits, claudeArgs} from '../../src/server/chat.ts';
import {answerQ, ownershipLesson, rustSubject, startRun, submitLesson} from '../helpers/fixtures.ts';
import {startInstance, type Instance} from '../helpers/instance.ts';

let lc: Instance;
let fake: string;
const limits = {...chatLimits};
beforeEach(async () => {
  lc = await startInstance({settings: {exam_min_age_days: '0'}});
  fake = join(lc.dir, 'fake-claude', 'claude');
  await Bun.$`mkdir -p ${join(lc.dir, 'fake-claude')}`;
  copyFileSync(join(import.meta.dir, '..', 'helpers', 'fake-claude.sh'), fake);
  await Bun.$`chmod +x ${fake}`;
  setSetting(lc.db, 'claude_path', fake);
});
afterEach(async () => {
  Object.assign(chatLimits, limits);
  await lc.stop();
});

const fakeDir = () => join(lc.dir, 'fake-claude');
const mode = (m: string) => writeFileSync(join(fakeDir(), 'mode'), m);
const sentArgs = () => readFileSync(join(fakeDir(), 'args.bin'), 'utf8').split('\0').slice(0, -1);
const sentStdin = () => readFileSync(join(fakeDir(), 'stdin.txt'), 'utf8');
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const KEYS = ['stack-vs-heap', 'ownership', 'moves'];

/** The ownership lesson; with `three`, it introduces enough concepts for a checkup. */
async function lesson(three = false) {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const base = ownershipLesson();
  const submitted = await submitLesson(
    lc,
    subject,
    run,
    three ? ownershipLesson({concepts: KEYS.map(key => ({key, role: 'new'})), blocks: [...base.blocks, {type: 'markdown', approach: 'explanation', concepts: KEYS, body: {md: 'Stack, heap, owners and moves.'}}]}) : base,
  );
  expect(submitted.code).toBe(0);
  return {subject, lessonId: submitted.json.lesson.id as string, inline: submitted.json.question_ids.q1 as string};
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  fetch(`${lc.url}${path}`, {method: 'POST', headers: {authorization: `Bearer ${lc.token('you')}`, 'content-type': 'application/json', ...headers}, body: JSON.stringify(body), ...(signal === undefined ? {} : {signal})});

test('a chat on a lesson runs claude with no tools in an empty folder, and keeps both sides', async () => {
  const {lessonId} = await lesson();
  const first = await lc.j(['chat', 'lesson', lessonId, "I don't get what a move is"]);
  expect(first.code).toBe(0);
  expect(first.json.reply).toMatchObject({role: 'tutor', text: 'What do you think a move does?', model: 'sonnet', error: null});

  // Exactly the arguments the guard holds it to: no tools, no MCP, no settings, no saved session.
  expect(sentArgs()).toEqual(claudeArgs('sonnet'));
  const args = sentArgs();
  expect(args[args.indexOf('--tools') + 1]).toBe('');
  expect(args).toContain('--strict-mcp-config');
  expect(args).toContain('--no-session-persistence');
  expect(args).not.toContain('--resume');
  const cwd = readFileSync(join(fakeDir(), 'cwd.txt'), 'utf8').trim();
  expect(cwd.endsWith('/chat')).toBe(true);
  expect(readdirSync(cwd)).toEqual([]);

  // The lesson goes in as material; an inline check not yet answered goes in blank.
  const stdin = sentStdin();
  expect(stdin).toContain('## The lesson: Ownership: who frees the memory');
  expect(stdin).toContain('Every value has exactly one **owner**');
  expect(stdin).toContain("An inline check the learner hasn't answered yet");
  expect(stdin).not.toContain('After `let s2 = s1;`');
  expect(stdin).toContain("# Their new message\n\nI don't get what a move is");

  // Going on sends the whole transcript; the chat keeps four messages in order.
  const chatId = first.json.chat.id as string;
  const second = await lc.j(['chat', '--continue', chatId, 'it copies the pointer?']);
  expect(second.code).toBe(0);
  expect(sentStdin()).toContain("**Learner:** I don't get what a move is\n\n**You:** What do you think a move does?");
  const shown = await lc.j(['chat', 'show', chatId]);
  expect(shown.json.chat.messages.map((m: {role: string}) => m.role)).toEqual(['learner', 'tutor', 'learner', 'tutor']);
  expect(shown.json.chat.about).toBe('Ownership: who frees the memory');
  expect((await lc.cli(['chat', 'show', chatId])).stdout).toContain('You: it copies the pointer?');
  // The tutor can read it; the examiner never.
  expect((await lc.j(['chat', 'show', chatId], {as: 'agent:tutor'})).code).toBe(0);
  const examiner = await fetch(`${lc.url}/api/chats/${chatId}`, {headers: {authorization: `Bearer ${lc.token('agent:examiner')}`}});
  expect(examiner.status).toBe(403);
});

test('a chat on an answered question sees the question, the answer and why it was wrong; the inline check shows once answered', async () => {
  const {lessonId, inline} = await lesson();
  const wrong = await answerQ(lc, {question: inline, lesson: lessonId, answer: 'a'});
  const chat = await lc.j(['chat', 'answer', wrong.attempt.id, 'why is a wrong?']);
  expect(chat.code).toBe(0);
  const stdin = sentStdin();
  expect(stdin).toContain('## The question they answered\nAfter `let s2 = s1;`, what happens if you use `s1`?');
  expect(stdin).toContain('It was wrong.');
  expect(stdin).toContain('Why their pick was wrong: That would mean two owners, and a double free.');
  expect(stdin).toContain('## The lesson that taught it: Ownership: who frees the memory');
  expect(chat.json.chat).toMatchObject({target: 'attempt', question_id: inline, lesson_id: lessonId});
  // Listed under the question, for the panel's "past chats".
  expect((await lc.j(['chat', 'show', chat.json.chat.id])).json.chat.about).toBe('After `let s2 = s1;`, what happens if you use `s1`?');
  const listed = await fetch(`${lc.url}/api/chats?question=${inline}`, {headers: {authorization: `Bearer ${lc.token('you')}`}});
  expect(((await listed.json()) as any).chats).toHaveLength(1);
});

test('only the learner chats, and only when the chat is on', async () => {
  const {lessonId} = await lesson();
  expect((await lc.j(['chat', 'lesson', lessonId, 'hi'], {as: 'agent:tutor'})).code).toBe(2);
  setSetting(lc.db, 'chat', 'off');
  const off = await lc.j(['chat', 'lesson', lessonId, 'hi']);
  expect(off.code).toBe(2);
  expect(off.json.error).toContain('the chat is off');
  expect(existsSync(join(fakeDir(), 'args.bin'))).toBe(false);
});

test('a checkup question is refused, and so is everything while a checkup is open', async () => {
  const {subject, lessonId} = await lesson(true);
  await lc.j(['finish', lessonId]);
  const run = (await lc.j(['run', 'start'], {as: 'agent:examiner'})).json.run.id as string;
  expect((await lc.j(['exam', 'start', subject, '--run', run], {as: 'agent:examiner'})).code).toBe(0);
  const exam = {rationale: 'A check.', items: KEYS.map(key => ({question: {type: 'short_text', aim: 'apply', difficulty: 3, concepts: [key], prompt: `About ${key}?`, body: {accept: ['owner']}, explanation: 'The owner.'}}))};
  const submitted = await lc.j(['exam', 'submit', subject, '--run', run, '--file', lc.file('exam.json', exam)], {as: 'agent:examiner'});
  expect(submitted.code).toBe(0);
  const answered = await answerQ(lc, {question: submitted.json.question_ids[0], quiz: submitted.json.quiz.id, answer: 'owner'});
  expect(answered.attempt.context).toBe('exam');

  // An answered checkup question never reaches the chat.
  const onExam = await lc.j(['chat', 'answer', answered.attempt.id, 'why?']);
  expect(onExam.code).toBe(2);
  expect(onExam.json.error).toContain('checkup');

  // The checkup is begun and not finished, so the chat is closed on everything until it is.
  const whileOpen = await lc.j(['chat', 'lesson', lessonId, 'hi']);
  expect(whileOpen.code).toBe(2);
  expect(whileOpen.json.error).toContain('finish the checkup first');
  expect(existsSync(join(fakeDir(), 'args.bin'))).toBe(false);
  for (const id of submitted.json.question_ids.slice(1)) await answerQ(lc, {question: id, quiz: submitted.json.quiz.id, answer: 'owner'});
  expect((await lc.j(['chat', 'lesson', lessonId, 'hi'])).code).toBe(0);
  expect((await lc.j(['chat', 'answer', answered.attempt.id, 'why?'])).code).toBe(2);
});

test('a missing claude, one that is not signed in, and one that crashes each say what to fix', async () => {
  const {lessonId} = await lesson();
  setSetting(lc.db, 'claude_path', join(lc.dir, 'nowhere', 'claude'));
  const missing = await lc.j(['chat', 'lesson', lessonId, 'hi']);
  expect(missing.code).toBe(4);
  expect(missing.json.error).toContain('nothing is there');
  expect(lc.db.query('SELECT COUNT(*) AS n FROM chats').get()).toEqual({n: 0});
  setSetting(lc.db, 'claude_path', fake);

  mode('auth');
  const auth = await lc.j(['chat', 'lesson', lessonId, 'hi']);
  expect(auth.code).toBe(0);
  expect(auth.json.reply.error).toContain("couldn't sign in");
  mode('crash');
  const crash = await lc.j(['chat', '--continue', auth.json.chat.id, 'hi again']);
  expect(crash.json.reply.error).toContain('something broke');
  // A failed reply stays out of the next turn's transcript.
  mode('ok');
  await lc.j(['chat', '--continue', auth.json.chat.id, 'third time']);
  expect(sentStdin()).not.toContain('**You:**');
  expect(sentStdin()).toContain('**Learner:** hi again');
});

test('a turn is stopped at the timeout, and when the browser goes away', async () => {
  const {lessonId} = await lesson();
  mode('slow');
  chatLimits.turnMs = 500;
  const timed = await lc.j(['chat', 'lesson', lessonId, 'hi']);
  expect(timed.json.reply).toMatchObject({text: 'Let me', error: expect.stringContaining('no reply within')});
  expect(alive(Number(readFileSync(join(fakeDir(), 'pid.txt'), 'utf8')))).toBe(false);

  chatLimits.turnMs = 20_000;
  const abort = new AbortController();
  const response = await post(`/api/chats/${timed.json.chat.id}/messages`, {text: 'still there?'}, {accept: 'text/event-stream'}, abort.signal);
  const reader = response.body!.getReader();
  await reader.read(); // start
  abort.abort();
  await Bun.sleep(300);
  const pid = Number(readFileSync(join(fakeDir(), 'pid.txt'), 'utf8'));
  expect(alive(pid)).toBe(false);
  const shown = await lc.j(['chat', 'show', timed.json.chat.id]);
  expect(shown.json.chat.messages.at(-1)).toMatchObject({role: 'tutor', error: expect.stringContaining('page went away')});
});

test('a browser gets the reply as it streams; a second message while one is answered waits', async () => {
  const {lessonId} = await lesson();
  const response = await post('/api/chats', {target: 'lesson', ref: lessonId, text: 'what is a move?'}, {accept: 'text/event-stream'});
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const text = await response.text();
  const events = text.split('\n\n').filter(e => e.startsWith('event:')).map(e => e.split('\n')[0]!.slice('event: '.length));
  expect(events).toEqual(['start', 'delta', 'delta', 'done']);
  expect(text).toContain('"text":" think a move does?"');

  mode('slow');
  chatLimits.turnMs = 1500;
  const chat = JSON.parse(text.split('event: done\ndata: ')[1]!.trim()).chat.id as string;
  const first = post(`/api/chats/${chat}/messages`, {text: 'one'});
  await Bun.sleep(150);
  const second = await post(`/api/chats/${chat}/messages`, {text: 'two'});
  expect(second.status).toBe(409);
  expect(((await second.json()) as any).error).toContain('still answering');
  expect(((await (await first).json()) as any).reply.error).toContain('no reply within');
});

test('M29: a reply can be marked helpful or wrong, and time with the panel open adds up apart from the lesson', async () => {
  const {lessonId} = await lesson();
  const chat = (await lc.j(['chat', 'lesson', lessonId, 'what is a move?'])).json.chat.id as string;
  const react = (seq: number, kind: string, token = lc.token('you')) =>
    fetch(`${lc.url}/api/chats/${chat}/messages/${seq}/react`, {method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'}, body: JSON.stringify({kind})});
  expect(((await (await react(2, 'wrong')).json()) as any).message).toMatchObject({seq: 2, role: 'tutor', reaction: 'wrong'});
  expect(((await (await react(2, 'none')).json()) as any).message.reaction).toBeNull();
  expect((await react(1, 'helpful')).status).toBe(404); // the learner's own message
  expect((await react(2, 'great')).status).toBe(400);
  expect((await react(2, 'helpful', lc.token('agent:tutor'))).status).toBe(403);

  const seen = (seconds: unknown) => post(`/api/chats/${chat}/seen`, {seconds}).then(r => r.json() as Promise<any>);
  expect((await seen(12.5)).seconds).toBe(12.5);
  expect((await seen(5000)).seconds).toBe(612.5); // one report counts ten minutes at most
  expect((await seen(-3)).seconds).toBe(612.5);
  const lessonSeconds = (lc.db.query('SELECT active_seconds FROM lessons WHERE id = ?').get(lessonId) as {active_seconds: number} | null)?.active_seconds ?? 0;
  expect(lessonSeconds).toBe(0);
});
