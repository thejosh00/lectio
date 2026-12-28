/**
 * A review load that fits the day (#12).
 *
 * With a fitted forgetting scale nearly every concept of a subject can be due every day, so
 * "due" alone no longer says what to bring back. A subject's minutes hold only so many
 * answers: what is left of the day after its lesson, at this learner's seconds per question.
 * The due concepts are ranked, lowest recall first, and only those that fit are today's
 * reviews; the rest are put off to another day. Answers already given today and questions
 * still waiting in a quiz use the same room.
 *
 * A concept missed in a finished checkup is due whatever its memory says, comes before the
 * rest, and is offered even when the room is used, until a quiz or practice asks it (#16).
 */
import {lessonShareOf} from './estimate.ts';
import {retained, type AttemptFact} from './measures.ts';

/** However long the lesson, a day has room for this many answers. */
export const MIN_REVIEW_ROOM = 3;

/** Where the lesson's minutes came from: the written lesson, the budget's share for one still coming, or no lesson today. */
export type LessonFrom = 'written' | 'share' | 'none';

/** A due concept as the ranking needs it. */
export interface DueReview {
  key: string;
  /** Retrievability today, 0–1. */
  recall: number;
  due: string;
  position: number;
  /** A quiz waiting for the learner already asks it. */
  in_quiz: boolean;
  /** Missed in a finished checkup and not asked since (#16). */
  checkup_missed?: boolean;
}

/** A first try on a finished checkup, on one of its question's concepts. */
export interface CheckupTry extends Pick<AttemptFact, 'score' | 'confidence' | 'hints_used'> {
  concept: string;
  /** When its checkup was finished. */
  finished: string;
}

/**
 * Concepts a finished checkup missed that no quiz or practice has asked since, each with when
 * that checkup finished (the latest, if several missed it). Missed is what the checkup measure
 * calls it: not right, or right by a guess. `lastAsked` is each concept's latest quiz or
 * practice answer; a later checkup clears nothing, since it isn't review.
 */
export function pendingMisses(tries: readonly CheckupTry[], lastAsked: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of tries) {
    if (t.score === null || retained(t) || (lastAsked.get(t.concept) ?? '') > t.finished) continue;
    if ((out.get(t.concept) ?? '') < t.finished) out.set(t.concept, t.finished);
  }
  return out;
}

export interface ReviewLoadInput {
  minutes_per_day: number;
  /** The lesson to read today (or read today) at this learner's pace; null without one. */
  lesson: {minutes: number} | null;
  /** No lesson yet, but one is coming today. */
  lesson_expected: boolean;
  seconds_per_question: number;
  /** First tries in the subject's quizzes and practice today. */
  answered_today: number;
  /** Unanswered questions in the quizzes waiting for the learner. */
  waiting: number;
  due: readonly DueReview[];
}

export interface ReviewLoad {
  /** Every due concept. */
  due: number;
  /** The day's minutes for answering: the budget less the lesson. */
  minutes: number;
  lesson_minutes: number;
  lesson_from: LessonFrom;
  seconds_per_question: number;
  /** The answers those minutes hold, never under {@link MIN_REVIEW_ROOM}. */
  room: number;
  answered_today: number;
  waiting: number;
  /** Due concepts a waiting quiz already asks: part of the day, neither offered again nor put off. */
  in_quiz: number;
  /** The keys of today's reviews: those a checkup missed, then the rest, lowest recall first in each. */
  today: string[];
  /** Every due concept that is due because a checkup missed it, in `today` or in a waiting quiz. */
  checkup_missed: string[];
  /** Due concepts that don't fit today. */
  put_off: number;
}

/** Lowest recall first; ties by earlier due, then position, then key. */
export function rankDue<T extends Omit<DueReview, 'in_quiz'>>(due: readonly T[]): T[] {
  return [...due].sort((a, b) => a.recall - b.recall || (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) || a.position - b.position || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export function reviewLoad(input: ReviewLoadInput): ReviewLoad {
  const lessonFrom: LessonFrom = input.lesson !== null ? 'written' : input.lesson_expected ? 'share' : 'none';
  const lessonMinutes = input.lesson !== null ? input.lesson.minutes : input.lesson_expected ? lessonShareOf(input.minutes_per_day) : 0;
  const minutes = Math.max(0, input.minutes_per_day - lessonMinutes);
  const room = Math.max(MIN_REVIEW_ROOM, Math.floor((minutes * 60) / input.seconds_per_question));
  const left = Math.max(0, room - input.answered_today - input.waiting);
  const offered = rankDue(input.due.filter(d => !d.in_quiz));
  const missed = offered.filter(d => d.checkup_missed === true);
  const rest = offered.filter(d => d.checkup_missed !== true);
  const today = [...missed, ...rest.slice(0, Math.max(0, left - missed.length))].map(d => d.key);
  const inQuiz = input.due.length - offered.length;
  return {
    due: input.due.length,
    minutes,
    lesson_minutes: lessonMinutes,
    lesson_from: lessonFrom,
    seconds_per_question: input.seconds_per_question,
    room,
    answered_today: input.answered_today,
    waiting: input.waiting,
    in_quiz: inQuiz,
    today,
    checkup_missed: rankDue(input.due.filter(d => d.checkup_missed === true)).map(d => d.key),
    put_off: input.due.length - inQuiz - today.length,
  };
}
