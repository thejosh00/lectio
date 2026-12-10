import {expect, test} from 'bun:test';
import {ANSWER_SECONDS_MAX, calibrate, dayBudget, dayBudgetWarning, learnerLessonEstimate, learnerQuizEstimate} from '../../src/core/estimate.ts';

const lesson = (estimate_seconds: number, active_seconds: number) => ({estimate_seconds, active_seconds});
const none = {answer_seconds: [], generic_seconds_per_question: 45};

test('under 3 timed lessons the ratio is 1 and not calibrated', () => {
  const c = calibrate({...none, lessons: [lesson(100, 300), lesson(100, 300)]});
  expect(c).toMatchObject({ratio: 1, n: 2, calibrated: false});
  expect(learnerLessonEstimate(600, c)).toEqual({minutes: 10, ratio: 1, n: 2, calibrated: false});
});

test('the ratio is the median of active ÷ estimated over the newest 7, to 2 places', () => {
  // Newest first: the 8th (a 10× outlier) is past the window; the median of the 7 is 2.1.
  const lessons = [lesson(100, 210), lesson(100, 150), lesson(200, 500), lesson(100, 210), lesson(300, 300), lesson(100, 400), lesson(100, 190), lesson(100, 1000)];
  const c = calibrate({...none, lessons});
  expect(c).toMatchObject({ratio: 2.1, n: 7, calibrated: true});
  expect(learnerLessonEstimate(600, c)).toEqual({minutes: 21, ratio: 2.1, n: 7, calibrated: true});
  // An even count takes the middle two; thirds round to 2 places.
  expect(calibrate({...none, lessons: [lesson(300, 400), lesson(300, 500), lesson(300, 600), lesson(300, 700)]}).ratio).toBe(1.83);
});

test('lessons without an estimate or without active seconds are left out', () => {
  const c = calibrate({...none, lessons: [lesson(0, 300), lesson(100, 0), lesson(100, 200), lesson(100, 200)]});
  expect(c).toMatchObject({ratio: 1, n: 2, calibrated: false});
});

test('seconds per question: the median of the newest 30 timed answers, from 5', () => {
  const generic = {lessons: [], generic_seconds_per_question: 45};
  expect(calibrate({...generic, answer_seconds: [60, 70, 80, 90]})).toMatchObject({seconds_per_question: 45, question_n: 4, question_calibrated: false});
  // 0 s and over-ceiling answers don't count.
  const c = calibrate({...generic, answer_seconds: [0, ANSWER_SECONDS_MAX + 1, 60, 70, 80, 90, 3600, 100]});
  expect(c).toMatchObject({seconds_per_question: 80, question_n: 5, question_calibrated: true});
  expect(calibrate({...generic, answer_seconds: [...Array(30).fill(20), ...Array(40).fill(500)]}).seconds_per_question).toBe(20);
  expect(learnerQuizEstimate({questions: 4, generic_seconds: 180}, c)).toEqual({minutes: 5, seconds_per_question: 80, n: 5, calibrated: true});
});

test('an uncalibrated quiz keeps its generic estimate, figures and widgets included', () => {
  const c = calibrate({lessons: [], answer_seconds: [], generic_seconds_per_question: 45});
  expect(learnerQuizEstimate({questions: 4, generic_seconds: 240}, c)).toEqual({minutes: 4, seconds_per_question: 45, n: 0, calibrated: false});
  expect(learnerQuizEstimate({questions: 0, generic_seconds: 0}, c).minutes).toBe(1);
});

test('the day budget warning: only when calibrated, and naming both numbers', () => {
  const day = {minutes_per_day: 15};
  // Uncalibrated: the generic checks speak for it.
  expect(dayBudgetWarning({...day, lesson: {minutes: 20, calibrated: false}, quiz: {minutes: 10, calibrated: false}})).toBeNull();
  // Within budget.
  expect(dayBudgetWarning({...day, lesson: {minutes: 9, calibrated: true}, quiz: {minutes: 6, calibrated: false}})).toBeNull();
  // Over: lesson 12 + quiz 6.
  expect(dayBudgetWarning({...day, lesson: {minutes: 12, calibrated: true}, quiz: {minutes: 6, calibrated: false}})).toBe(
    "for this learner, the lesson about 12 min and the quiz about 6 min come to about 18 min, over this subject's 15 min/day. Cut an idea rather than compress the sentences.",
  );
  // No quiz yet: its share (15 − 9 = 6) stands in.
  // #10: on the share alone it says what the quiz has room for, not to cut the lesson on a guess.
  expect(dayBudgetWarning({...day, lesson: {minutes: 10, calibrated: true}, quiz: null})).toBe(
    "for this learner, the lesson about 10 min and the quiz's share of 6 min come to about 16 min, over this subject's 15 min/day. Keep the quiz to about 5 min (15 − 10) or cut an idea; the quiz submit checks the day again with the quiz's own estimate.",
  );
  expect(dayBudgetWarning({...day, lesson: {minutes: 9, calibrated: true}, quiz: null})).toBeNull();
  // A quiz with no lesson that day.
  expect(dayBudgetWarning({...day, lesson: null, quiz: {minutes: 16, calibrated: true}})).toContain('no lesson and the quiz about 16 min come to about 16 min');
});

test('dayBudget: the written quiz, else the planned one, else the share (#10)', () => {
  const day = {minutes_per_day: 25};
  const lesson = {minutes: 16, calibrated: true};
  // The CV case: no quiz yet, its share (25 − 15 = 10) stands in, and the day is over on that guess.
  expect(dayBudget({...day, lesson, quiz: null})).toEqual({minutes_per_day: 25, lesson_minutes: 16, quiz_minutes: 10, quiz_from: 'share', total_minutes: 26, over: true, calibrated: true});
  expect(dayBudgetWarning({...day, lesson, quiz: null})).toBe(
    "for this learner, the lesson about 16 min and the quiz's share of 10 min come to about 26 min, over this subject's 25 min/day. Keep the quiz to about 9 min (25 − 16) or cut an idea; the quiz submit checks the day again with the quiz's own estimate.",
  );
  // Planned at 8 min: it fits.
  const planned = {questions: 4, minutes: 8, calibrated: true};
  expect(dayBudget({...day, lesson, quiz: null, planned_quiz: planned})).toEqual({minutes_per_day: 25, lesson_minutes: 16, quiz_minutes: 8, quiz_from: 'planned', total_minutes: 24, over: false, calibrated: true});
  expect(dayBudgetWarning({...day, lesson, quiz: null, planned_quiz: planned})).toBeNull();
  // Planned long: the warning names the plan.
  expect(dayBudgetWarning({...day, lesson, quiz: null, planned_quiz: {questions: 6, minutes: 12, calibrated: true}})).toBe(
    "for this learner, the lesson about 16 min and the quiz you plan (6 questions, about 12 min) come to about 28 min, over this subject's 25 min/day. Cut an idea rather than compress the sentences.",
  );
  // A written quiz wins over a plan.
  expect(dayBudget({...day, lesson, quiz: {minutes: 12, calibrated: true}, planned_quiz: planned})).toMatchObject({quiz_minutes: 12, quiz_from: 'written', total_minutes: 28, over: true});
  expect(dayBudgetWarning({...day, lesson, quiz: {minutes: 12, calibrated: true}, planned_quiz: planned})).toContain('the quiz about 12 min come to about 28 min');
  // Uncalibrated: the totals are given, but never over.
  expect(dayBudget({...day, lesson: {minutes: 30, calibrated: false}, quiz: {minutes: 10, calibrated: false}})).toMatchObject({total_minutes: 40, over: false, calibrated: false});
  // A calibrated planned quiz calibrates the day.
  expect(dayBudget({...day, lesson: {minutes: 20, calibrated: false}, quiz: null, planned_quiz: {questions: 5, minutes: 10, calibrated: true}})).toMatchObject({over: true, calibrated: true});
  // The lesson alone fills the day: no room to keep the quiz to, so cut an idea.
  expect(dayBudgetWarning({...day, lesson: {minutes: 25, calibrated: true}, quiz: null})).toBe(
    "for this learner, the lesson about 25 min and the quiz's share of 10 min come to about 35 min, over this subject's 25 min/day. Cut an idea rather than compress the sentences.",
  );
  // No lesson that day.
  expect(dayBudget({...day, lesson: null, quiz: {minutes: 5, calibrated: true}})).toMatchObject({lesson_minutes: 0, quiz_minutes: 5, total_minutes: 5, over: false});
});
