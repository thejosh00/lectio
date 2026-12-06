/**
 * #9: the memory formula fits this learner's own forgetting scale per subject. A learner who
 * misses delayed reviews forgets faster than FSRS assumes: their scale goes above 1, their
 * reviews come sooner and recall_now is lower than plain FSRS would say. The predictions
 * measure scores the fitted formula out of sample, beside plain FSRS (`formula_default`).
 */
import {afterEach, expect, test} from 'bun:test';
import {answerQ, ownershipLesson, ownershipQuiz, rustSubject, startRun, submitLesson, submitQuiz} from '../helpers/fixtures.ts';
import {startInstance, type Instance} from '../helpers/instance.ts';

const TUTOR = {as: 'agent:tutor'};
const instances: Instance[] = [];
afterEach(async () => {
  for (const lc of instances.splice(0)) await lc.stop();
});

/**
 * The same history on an instance: day one the idea is learned and right; then a review
 * every three days, each predicted at 0.9 and missed, and a last one right.
 */
async function fastForgetter(minN: string) {
  const lc = await startInstance({settings: {memory_fit_min_n: minN}});
  instances.push(lc);
  const subject = await rustSubject(lc);
  const run = await startRun(lc);
  const lesson = await submitLesson(lc, subject, run, ownershipLesson());
  const inline = lesson.json.question_ids.q1 as string;
  const quiz = await submitQuiz(lc, subject, run, ownershipQuiz(lesson.json.lesson.id, inline));
  const [shortText] = quiz.json.question_ids as [string];
  await answerQ(lc, {question: inline, lesson: lesson.json.lesson.id, answer: 'b'});
  await lc.j(['finish', lesson.json.lesson.id]);
  await answerQ(lc, {question: shortText, quiz: quiz.json.quiz.id, answer: 'owner'});
  const quizzesAdded: string[] = [];
  for (const answer of ['nobody', 'the heap', 'a pointer', 'owner']) {
    lc.advance({days: 3});
    const reviewRun = await startRun(lc);
    const review = await submitQuiz(lc, subject, reviewRun, {rationale: 'review', items: [{role: 'review', existing: shortText, predict: 0.9}]});
    expect(review.code).toBe(0);
    quizzesAdded.push(review.json.quiz.added as string);
    lc.advance({minutes: 5});
    await answerQ(lc, {question: shortText, quiz: review.json.quiz.id, answer});
    await lc.j(['run', 'finish', reviewRun, '--outcome', 'ok', '--summary', 'Reviewed.'], TUTOR);
  }
  lc.advance({days: 1});
  const context = (await lc.j(['context'], TUTOR)).json.subjects[0];
  const shown = (await lc.j(['subject', 'show', 'Rust ownership'])).json.concepts.find((c: {key: string}) => c.key === 'ownership').memory;
  return {lc, subject, context, memory: shown, concept: context.concepts.find((c: {key: string}) => c.key === 'ownership'), quizzesAdded};
}

test('a learner who misses delayed reviews gets a forgetting scale above 1: earlier reviews, lower recall, scored out of sample', async () => {
  const fitted = await fastForgetter('3');
  const plain = await fastForgetter('1000');

  // The fit: four delayed outcomes, three of them misses.
  const fit = fitted.context.measures.predictions.fit;
  expect(fit).toMatchObject({n: 4, min_n: 3});
  expect(fit.forgetting_scale).toBeGreaterThan(1);
  expect(fit.brier_fitted).toBeLessThan(fit.brier_default);
  expect(fit.fitted_at).toEqual(expect.any(String));
  // Below the minimum, the same history keeps plain FSRS.
  expect(plain.context.measures.predictions.fit).toMatchObject({forgetting_scale: 1, n: 4, min_n: 1000});

  // The same FSRS state, read on the learner's scale.
  expect(fitted.memory.stability).toBe(plain.memory.stability);
  expect(fitted.memory.recall_now).toBeLessThan(plain.memory.recall_now);
  expect(fitted.memory.due < plain.memory.due).toBe(true);
  expect(fitted.concept.recall_now).toBeLessThan(plain.concept.recall_now);
  expect(fitted.concept.stability_days).toBeLessThan(plain.concept.stability_days);
  expect(fitted.concept.stability_days).toBeCloseTo(plain.concept.stability_days / fit.forgetting_scale, 0);

  // Predictions: plain FSRS beside the fitted formula on the same items.
  const p = fitted.context.measures.predictions;
  expect(p.n).toBe(4);
  expect(p.formula_default.bins).toHaveLength(5);
  // Out of sample, so not necessarily better: here the last review, right after three misses, surprised it.
  expect(p.formula.brier).not.toBe(p.formula_default.brier);
  // At k = 1 the two are the same number, as before #9.
  const q = plain.context.measures.predictions;
  expect(q.formula).toEqual(q.formula_default);
});

test('the formula behind a prediction knows only the outcomes before its quiz was written', async () => {
  const {lc, subject, quizzesAdded} = await fastForgetter('2');
  const {predictionFacts} = await import('../../src/db/measures.ts');
  const facts = predictionFacts(lc.ctx(), subject);
  expect(facts).toHaveLength(4);
  // The first two reviews were written with fewer than two delayed outcomes known: plain FSRS then.
  expect(facts[0]!.formula).toBe(facts[0]!.formula_default!);
  expect(facts[1]!.formula).toBe(facts[1]!.formula_default!);
  // From the third, a scale fitted on the misses before it.
  expect(facts[2]!.formula).toBeLessThan(facts[2]!.formula_default!);
  const scaleNow = () => lc.db.query('SELECT forgetting_scale FROM memory_fit WHERE subject_id = ?').get(subject) as {forgetting_scale: number};
  const scaleThen = scaleNow().forgetting_scale;

  // Later answers, all right, move the fit; the formula behind the earlier predictions stays as it was.
  const shortText = lc.db.query("SELECT id FROM questions WHERE type = 'short_text' AND subject_id = ?").get(subject) as {id: string};
  for (const days of [2, 3, 4, 5, 6]) {
    lc.advance({days});
    const run = await startRun(lc);
    const review = await submitQuiz(lc, subject, run, {rationale: 'review', items: [{role: 'review', existing: shortText.id, predict: 0.9}]});
    await answerQ(lc, {question: shortText.id, quiz: review.json.quiz.id, answer: 'owner'});
    await lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Reviewed.'], TUTOR);
  }
  expect(scaleNow().forgetting_scale).not.toBe(scaleThen);
  const after = predictionFacts(lc.ctx(), subject);
  expect(after).toHaveLength(9);
  expect(after.slice(0, 4).map(f => [f.formula, f.formula_default])).toEqual(facts.map(f => [f.formula, f.formula_default]));
  expect(quizzesAdded).toHaveLength(4);
});

test('a database from before #9 gets its first fit at startup, and its due dates move to it', async () => {
  const {lc, subject, memory} = await fastForgetter('3');
  const {ensureMemoryFits} = await import('../../src/db/memory.ts');
  const {scaledDue} = await import('../../src/core/forgetting.ts');
  const conceptId = (lc.db.query("SELECT id FROM concepts WHERE key = 'ownership'").get() as {id: string}).id;
  const fsrsDue = (lc.db.query('SELECT due FROM concept_memory WHERE concept_id = ?').get(conceptId) as {due: string}).due;
  expect(fsrsDue).toBe(memory.due);
  // As the migration leaves it: no fit, and due dates on plain FSRS.
  lc.db.query('DELETE FROM memory_fit').run();
  lc.db.query('UPDATE concept_memory SET due = ? WHERE concept_id = ?').run('2099-01-01', conceptId);
  ensureMemoryFits(lc.ctx());
  const row = lc.db.query('SELECT forgetting_scale, n FROM memory_fit WHERE subject_id = ?').get(subject) as {forgetting_scale: number; n: number};
  expect(row.n).toBe(4);
  expect(row.forgetting_scale).toBeGreaterThan(1);
  expect((lc.db.query('SELECT due FROM concept_memory WHERE concept_id = ?').get(conceptId) as {due: string}).due).toBe(fsrsDue);
  expect(scaledDue({last_review_day: '2026-09-01', due: '2026-09-09'}, row.forgetting_scale) < '2026-09-09').toBe(true);
});
