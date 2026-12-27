/**
 * Guard (R57): a checkup measures what the learner holds only if whoever teaches can't see it
 * coming and whoever writes it can't see the lessons. So nothing the tutor or the builder reads
 * moves while a checkup is being answered, not even a count, and the examiner's token gets no
 * lesson: not from the event stream, a widget or an asset.
 */
import {afterEach, beforeEach, expect, test} from 'bun:test';
import {expireExams} from '../../src/db/exams.ts';
import {allRoutes} from '../../src/server/api.ts';
import {answerQ, ownershipLesson, rustSubject, startRun, submitLesson} from '../helpers/fixtures.ts';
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

const get = (actor: string, path: string) => fetch(`${lc.url}${path}`, {headers: {authorization: `Bearer ${lc.token(actor)}`}});

/** A checkup on three concepts taught yesterday; nothing answered yet. */
async function readyCheckup() {
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, ownershipLesson({
    concepts: KEYS.map(key => ({key, role: 'new'})),
    blocks: [{type: 'markdown', approach: 'explanation', concepts: KEYS, body: {md: 'Stack, heap, owners and moves.'}}],
    questions: [],
  }));
  expect(lesson.code).toBe(0);
  await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Day one.'], TUTOR);
  await lc.j(['finish', lesson.json.lesson.id]);
  lc.advance({days: 1});
  const examRun = (await lc.j(['run', 'start'], EXAMINER)).json.run.id as string;
  expect((await lc.j(['exam', 'start', subject, '--run', examRun], EXAMINER)).code).toBe(0);
  const items = KEYS.map(key => ({question: {type: 'short_text', aim: 'apply', difficulty: 3, concepts: [key], prompt: `Is ${key} so?`, body: {accept: ['yes']}, explanation: 'x'}}));
  const written = await lc.j(['exam', 'submit', subject, '--run', examRun, '--file', lc.file('exam.json', {items})], EXAMINER);
  expect(written.json).toMatchObject({ok: true});
  await lc.j(['run', 'finish', examRun, '--outcome', 'ok', '--summary', 'Wrote a checkup.'], EXAMINER);
  const quiz = written.json.quiz.id as string;
  const [first, second, third] = written.json.question_ids as [string, string, string];
  return {subject, lesson: lesson.json.lesson.id as string, quiz, first, second, third};
}

/** Every GET reply an actor can get, whole: each route, each id in each parameter, for all subjects and for one. */
async function everyReply(actor: string, ids: string[], subject: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const route of allRoutes().filter(r => r.method === 'GET')) {
    const paths = route.names.length === 0 ? [route.path] : ids.map(id => route.path.replace(/:[a-z_]+/g, encodeURIComponent(id)));
    for (const path of paths.flatMap(p => [p, `${p}?subject=${subject}&status=all&all=true`])) out[path] = await (await get(actor, path)).json();
  }
  return out;
}

test('while a checkup is being answered, nothing the tutor or the builder reads changes, not even a count', async () => {
  const c = await readyCheckup();
  const ids = [c.subject, c.lesson, c.quiz, c.first, c.second, ...KEYS];
  const read = async () => ({tutor: await everyReply('agent:tutor', ids, c.subject), builder: await everyReply('agent:builder', ids, c.subject)});
  const before = await read();
  expect(before.tutor['/api/context']).toMatchObject({ok: true, subjects: [{measures: {exams: {checkups: 0, by_concept: []}}}]});
  const learner = JSON.stringify(await (await get('you', `/api/quizzes/${c.quiz}`)).json());

  // Two of three answered, the clock standing still: a miss the learner disputes, and a right one.
  const miss = await answerQ(lc, {question: c.first, quiz: c.quiz, answer: 'no'});
  expect(await read()).toEqual(before);
  await lc.j(['dispute', miss.attempt.id]);
  await answerQ(lc, {question: c.second, quiz: c.quiz, answer: 'yes'});
  expect(await read()).toEqual(before);
  // The learner's view did move, so there was something to leak.
  expect(JSON.stringify(await (await get('you', `/api/quizzes/${c.quiz}`)).json())).not.toBe(learner);

  // The last answer finishes it, and then the counts are there.
  await answerQ(lc, {question: c.third, quiz: c.quiz, answer: 'yes'});
  const exams = (await lc.j(['context'], TUTOR)).json.subjects[0].measures.exams;
  expect(exams.checkups).toBe(1);
  expect(exams.by_concept.map((b: {concept: string; asked: number}) => [b.concept, b.asked])).toEqual([['moves', 1], ['ownership', 1], ['stack-vs-heap', 1]]);
});

test('a checkup that expired half answered counts for nobody', async () => {
  const c = await readyCheckup();
  await answerQ(lc, {question: c.first, quiz: c.quiz, answer: 'no'});
  lc.advance({days: 30});
  expect(expireExams(lc.ctx('lectio'))).toEqual([c.quiz]);
  for (const as of ['you', 'agent:tutor']) {
    expect((await lc.j(['progress', '--subject', c.subject], {as})).json.progress.exams).toMatchObject({checkups: 0, score: {n: 0}, by_concept: []});
  }
});

const MARKER = 'LESSON-ONLY';

/** An open event stream; `text()` is everything received up to a pause. */
async function listen(actor: string) {
  const controller = new AbortController();
  const response = await fetch(`${lc.url}/api/events?since=0`, {headers: {authorization: `Bearer ${lc.token(actor)}`}, signal: controller.signal});
  let text = '';
  const reading = (async () => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += decoder.decode(chunk.value, {stream: true});
  })().catch(() => {});
  return {
    async text() {
      await Bun.sleep(200);
      return text;
    },
    async close() {
      controller.abort();
      await reading;
    },
  };
}

test('the examiner gets no lesson from the event stream, a widget or an asset, and still hears about its own checkup', async () => {
  const c = await readyCheckup();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>${MARKER} asset</text></svg>`;
  const asset = (await lc.j(['asset', 'put', lc.file('a.svg', svg)], TUTOR)).json.asset.id as string;
  const lesson = await submitLesson(lc, c.subject, await startRun(lc), ownershipLesson({
    title: `${MARKER} title`,
    concepts: [{key: 'borrowing', role: 'new'}],
    blocks: [
      {type: 'markdown', approach: 'explanation', concepts: ['borrowing'], body: {md: `${MARKER} old text one`}},
      {type: 'markdown', approach: 'explanation', concepts: ['borrowing'], body: {md: `${MARKER} old text two`}},
      {type: 'widget', approach: 'interactive', concepts: ['borrowing'], body: {kind: 'interactive', html: `<p>${MARKER} widget</p>`, height: 200, alt: 'a probe', goal: 'none'}},
    ],
    questions: [],
  }));
  expect(lesson.code).toBe(0);
  const blocks = (await lc.j(['lesson', 'show', lesson.json.lesson.id], TUTOR)).json.lesson.blocks as Array<{id: string}>;
  const fix = async (block: string) => {
    const file = lc.file('block.json', {type: 'markdown', approach: 'explanation', concepts: ['borrowing'], body: {md: 'New text.'}});
    expect((await lc.j(['block', 'fix', block, '--file', file], TUTOR)).code).toBe(0);
  };

  // Block one is fixed before the streams open (catch-up), block two while they are (live).
  await fix(blocks[0]!.id);
  const [examiner, learner] = [await listen('agent:examiner'), await listen('you')];
  const caughtUp = {examiner: await examiner.text(), learner: await learner.text()};
  await fix(blocks[1]!.id);
  const answered = await answerQ(lc, {question: c.first, quiz: c.quiz, answer: 'no'});
  const all = {examiner: await examiner.text(), learner: await learner.text()};
  await examiner.close();
  await learner.close();

  // The learner sees each planted marker, so the probe finds what is there.
  expect(caughtUp.learner).toContain(`${MARKER} title`);
  expect(caughtUp.learner).toContain(`${MARKER} old text one`);
  expect(all.learner.slice(caughtUp.learner.length)).toContain(`${MARKER} old text two`);
  // The examiner sees none, nor any lesson's or block's event at all.
  expect(all.examiner).not.toContain(MARKER);
  for (const id of [lesson.json.lesson.id as string, c.lesson, ...blocks.map(b => b.id)]) expect(all.examiner).not.toContain(id);
  // Its own checkup's events still reach it: written (catch-up), answered (live).
  expect(caughtUp.examiner).toContain('"kind":"written"');
  expect(all.examiner.slice(caughtUp.examiner.length)).toContain(answered.attempt.id);

  for (const [path, route] of [[`/w/${blocks[2]!.id}`, '/w/:id'], [`/assets/${asset}`, '/assets/:id']] as const) {
    const seen = await get('you', path);
    expect([seen.status, (await seen.text()).includes(MARKER)]).toEqual([200, true]);
    expect((await get('agent:tutor', path)).status).toBe(200);
    const refused = await get('agent:examiner', path);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ok: false, code: 2, refused: true, error: `Reading ${route} is the learner's or the tutor's or the builder's to do; this token cannot do it`});
  }
});
