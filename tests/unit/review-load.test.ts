import {expect, test} from 'bun:test';
import {MIN_REVIEW_ROOM, pendingMisses, rankDue, reviewLoad, type CheckupTry, type DueReview, type ReviewLoadInput} from '../../src/core/reviewLoad.ts';

const concept = (key: string, recall: number, over: Partial<DueReview> = {}): DueReview => ({key, recall, due: '2026-09-10', position: 0, in_quiz: false, ...over});
/** 25 min a day, no lesson, 60 s a question: room for 25 answers. */
const day = (over: Partial<ReviewLoadInput> = {}): ReviewLoadInput => ({minutes_per_day: 25, lesson: null, lesson_expected: false, seconds_per_question: 60, answered_today: 0, waiting: 0, due: [], ...over});

test('when everything fits, every due concept is today and nothing is put off', () => {
  const load = reviewLoad(day({due: [concept('b', 0.8), concept('a', 0.5), concept('c', 0.7)]}));
  expect(load).toEqual({due: 3, minutes: 25, lesson_minutes: 0, lesson_from: 'none', seconds_per_question: 60, room: 25, answered_today: 0, waiting: 0, in_quiz: 0, today: ['a', 'c', 'b'], checkup_missed: [], put_off: 0});
  expect(reviewLoad(day())).toMatchObject({due: 0, today: [], put_off: 0});
});

test('overloaded, the lowest recall comes first; ties by earlier due, then position, then key', () => {
  const due = [
    concept('high', 0.9),
    concept('tie-key-b', 0.6, {position: 2}),
    concept('tie-key-a', 0.6, {position: 2}),
    concept('tie-position', 0.6, {position: 1}),
    concept('tie-due', 0.6, {due: '2026-09-08', position: 9}),
    concept('low', 0.2, {due: '2026-09-12'}),
  ];
  expect(rankDue(due).map(d => d.key)).toEqual(['low', 'tie-due', 'tie-position', 'tie-key-a', 'tie-key-b', 'high']);
  // 4 min at 60 s: room for 4 of the 6.
  const load = reviewLoad(day({minutes_per_day: 4, due}));
  expect(load).toMatchObject({due: 6, room: 4, today: ['low', 'tie-due', 'tie-position', 'tie-key-a'], put_off: 2});
});

test("the lesson's minutes come off the day: written, the budget's share, or none", () => {
  const due = Array.from({length: 30}, (_, i) => concept(`c${String(i).padStart(2, '0')}`, i / 100));
  const written = reviewLoad(day({lesson: {minutes: 14}, lesson_expected: true, due}));
  expect(written).toMatchObject({lesson_from: 'written', lesson_minutes: 14, minutes: 11, room: 11, put_off: 19});
  expect(written.today).toHaveLength(11);
  // No lesson yet but one is coming: its 60% share stands in.
  expect(reviewLoad(day({lesson_expected: true, due}))).toMatchObject({lesson_from: 'share', lesson_minutes: 15, minutes: 10, room: 10, put_off: 20});
  expect(reviewLoad(day({due}))).toMatchObject({lesson_from: 'none', lesson_minutes: 0, minutes: 25, room: 25, put_off: 5});
  // The room is whole answers at this learner's pace.
  expect(reviewLoad(day({seconds_per_question: 95, due}))).toMatchObject({seconds_per_question: 95, room: 15, put_off: 15});
});

test('a lesson longer than the day still leaves room for 3', () => {
  const due = [concept('a', 0.1), concept('b', 0.2), concept('c', 0.3), concept('d', 0.4)];
  const load = reviewLoad(day({lesson: {minutes: 40}, due}));
  expect(MIN_REVIEW_ROOM).toBe(3);
  expect(load).toMatchObject({lesson_from: 'written', lesson_minutes: 40, minutes: 0, room: 3, today: ['a', 'b', 'c'], put_off: 1});
});

test("today's answers and the questions still waiting use the room", () => {
  const due = Array.from({length: 12}, (_, i) => concept(`c${String(i).padStart(2, '0')}`, i / 100));
  const load = reviewLoad(day({minutes_per_day: 10, answered_today: 4, waiting: 3, due}));
  expect(load).toMatchObject({room: 10, answered_today: 4, waiting: 3, today: ['c00', 'c01', 'c02'], put_off: 9});
});

test('a due concept a waiting quiz already asks is neither offered nor put off', () => {
  const due = [concept('a', 0.1, {in_quiz: true}), concept('b', 0.2), concept('c', 0.3, {in_quiz: true}), concept('d', 0.4), concept('e', 0.5)];
  // Room 5, two questions waiting: 3 left, and the three not in the quiz fit.
  expect(reviewLoad(day({minutes_per_day: 5, waiting: 2, due}))).toMatchObject({due: 5, in_quiz: 2, today: ['b', 'd', 'e'], put_off: 0});
  // Room 3: one left.
  expect(reviewLoad(day({minutes_per_day: 3, waiting: 2, due}))).toMatchObject({due: 5, in_quiz: 2, today: ['b'], put_off: 2});
});

test('what is left never goes below zero', () => {
  const due = [concept('a', 0.1), concept('b', 0.2)];
  const load = reviewLoad(day({minutes_per_day: 5, answered_today: 9, waiting: 4, due}));
  expect(load).toMatchObject({room: 5, today: [], put_off: 2, in_quiz: 0});
});

test('what a checkup missed comes first, even past the room, and uses the room before the rest (#16)', () => {
  const due = [concept('low', 0.2), concept('mid', 0.5), concept('missed-b', 0.99, {checkup_missed: true}), concept('missed-a', 0.94, {checkup_missed: true}), concept('asked', 0.9, {checkup_missed: true, in_quiz: true})];
  // Room for 3: the two missed, then the lowest recall. The missed one a quiz already asks isn't offered again.
  expect(reviewLoad(day({minutes_per_day: 3, due}))).toMatchObject({due: 5, today: ['missed-a', 'missed-b', 'low'], checkup_missed: ['asked', 'missed-a', 'missed-b'], in_quiz: 1, put_off: 1});
  // The day's answers are given: the missed are still offered, nothing else is.
  expect(reviewLoad(day({minutes_per_day: 3, answered_today: 9, due}))).toMatchObject({today: ['missed-a', 'missed-b'], put_off: 2});
});

test('a miss is pending until a quiz or practice asks the concept after its checkup finished (#16)', () => {
  const at = (concept: string, finished: string, over: Partial<CheckupTry> = {}): CheckupTry => ({concept, finished, score: 0, confidence: 'sure', hints_used: 0, ...over});
  const [first, second] = ['2026-09-10T10:00:00Z', '2026-09-17T10:00:00Z'];
  const tries = [
    at('right', first, {score: 1}),
    at('guessed', first, {score: 1, confidence: 'guess'}),
    at('partly', first, {score: 0.5}),
    at('asked-before', first),
    at('asked-since', first),
    at('right-later', first),
    at('right-later', second, {score: 1}),
    at('missed-again', first),
    at('missed-again', second),
  ];
  const asked = new Map([['asked-before', '2026-09-10T09:00:00Z'], ['asked-since', '2026-09-11T09:00:00Z'], ['missed-again', '2026-09-11T09:00:00Z']]);
  expect([...pendingMisses(tries, asked)]).toEqual([['guessed', first], ['partly', first], ['asked-before', first], ['right-later', first], ['missed-again', second]]);
});
