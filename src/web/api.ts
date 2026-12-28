/**
 * The web app's view of the server: the same JSON API the CLI uses, signed in by a
 * session cookie.
 */
import type {Concept, Feedback, Lesson, NoteVersion, Quiz, Run, Subject} from '../core/types.ts';

export type {Concept, Feedback, Lesson, NoteVersion, Quiz, Run, Subject};

export interface WhoAmI {
  actor: string;
  role: string;
  version: string;
  today: string;
  timezone: string;
  /** The daily backup: when the newest was written, and whether it has stopped (see backupStatus in src/db/backup.ts). */
  backup?: {last: string | null; stale: boolean};
}

export interface LearnerQuestion {
  id: string;
  type: string;
  prompt: string;
  body: Record<string, unknown>;
  hints: string[];
  graded_by: 'app' | 'self' | 'widget';
  disputable: boolean;
  version: number;
  concepts: string[];
  /** The picture it asks about (M19). */
  figure?: QuestionFigure | null;
}

/** A question's picture: an asset or mermaid source, and its alt. */
export interface QuestionFigure {
  asset?: string;
  mermaid?: string;
  alt: string;
}

export interface Outcome {
  attempt_id: string;
  question_id: string;
  score: number | null;
  graded_by: string | null;
  confidence: string;
  answer: unknown;
  hints_used: number;
  at: string;
  needs_self_grade: boolean;
  disputable: boolean;
  misconception: string | null;
  why: string | null;
  detail: Record<string, boolean> | null;
  /** Blank → tag and blank → why, for the wrong blanks the tutor saw coming (#13). */
  part_misconceptions: Record<string, string> | null;
  part_whys: Record<string, string> | null;
  key: Record<string, unknown>;
  answer_text: string;
  explanation: string;
  /** The picture shown with the answer (M19). */
  answer_figure?: QuestionFigure | null;
  agent_score: number | null;
  agent_note: string | null;
  /** The tutor's prediction for this quiz item, once the answer is graded. */
  predicted: number | null;
}

export interface QuizProgress {
  total: number;
  answered: number;
  graded: number;
  score: number | null;
  by_role: Record<string, {total: number; answered: number; right: number}>;
}

export interface BlockView {
  id: string;
  lesson_id: string;
  position: number;
  type: string;
  approach: string;
  concepts: string[];
  body: Record<string, unknown>;
  version: number;
  question?: LearnerQuestion;
  answered?: Outcome | null;
}

export interface LessonDetail extends Lesson {
  subject: {id: string; title: string};
  concepts: Array<{key: string; title: string; role: string; status: string}>;
  blocks: BlockView[];
  quiz: {id: string; state: string; kind: string} | null;
  estimate_minutes: number;
  feedback: Feedback[];
}

export interface QuizDetail extends Quiz {
  subject: {id: string; title: string};
  lesson: {id: string; title: string; state: string} | null;
  items: Array<{position: number; role: string; question: LearnerQuestion; answered: Outcome | null}>;
  progress: QuizProgress;
  blocked: string | null;
  estimate_minutes: number;
  concepts: Array<{key: string; title: string}>;
}

export interface TodayQuiz {
  id: string;
  kind: string;
  state: string;
  day: string;
  counts: Record<string, number>;
  estimate_minutes: number;
  progress: QuizProgress;
  blocked: string | null;
}

export interface TodayView {
  day: string;
  subjects: Array<{
    subject: Subject;
    lesson: (Pick<Lesson, 'id' | 'title' | 'day' | 'state' | 'estimated_minutes' | 'objectives'> & {is_today: boolean}) | null;
    quizzes: TodayQuiz[];
    waiting: {why: string; message: string} | null;
    practice_due: number;
    checkup_missed: number;
    reviews: {due: number; put_off: number; in_quiz: number; answered_today: number; room: number};
  }>;
  replies: Feedback[];
  practice_due: number;
  improvements?: number;
  /** The tutor changed how it teaches since you last looked (M13). */
  playbook_changed?: {version: number; note: string; at: string} | null;
}

/** The tutor's playbook (M13). */
export interface PlaybookView {
  scope: string;
  body: string;
  version: number;
  actor: string | null;
  note: string;
  at: string | null;
  learner_lines: string[];
  next_change_from: string | null;
}

export interface Memory {
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_review: string;
  due: string;
  recall_now: number;
  is_due: boolean;
}

export interface NoteView {
  scope: string;
  body: string;
  version: number;
  actor: string | null;
  note: string;
  at: string | null;
  learner_lines: string[];
}

export interface Rate {
  n: number;
  rate: number | null;
}

export interface Progress {
  subject: {id: string; title: string} | null;
  retention: Rate;
  retention_by_week: Array<{week: string} & Rate>;
  same_day_accuracy: Rate;
  same_day_accuracy_by_week: Array<{week: string} & Rate>;
  target_accuracy: number;
  calibration: {by_confidence: Record<'sure' | 'think' | 'guess', Rate>; sure_but_wrong: Array<{key: string; count: number}>};
  misconceptions: Array<{tag: string; count: number; last_seen: string; concept_keys: string[]}>;
  approaches: Array<{approach: string; with: {concepts: number} & Rate; without: {concepts: number} & Rate; blocks: number; median_seen_seconds: number | null; completion: Rate | null; helpful: number; confusing: number}>;
  question_types: Array<{group: string; retention: Rate; same_day_accuracy: Rate}>;
  aims: Array<{group: string; retention: Rate; same_day_accuracy: Rate}>;
  load: {budget_minutes: number; days: Array<{day: string; minutes: number}>; median_minutes: number | null; over_budget_days: number; lessons_finished: number; lessons_skipped: number; skip_reasons: Record<string, number>} | null;
  hypotheses: Array<{id: string; day: string; title: string; hypothesis: string; ready_for_verdict: boolean}>;
  concepts: {total: number; introduced: number; known: number; solid: number; due: number};
  predictions: Predictions;
  exams: Checkups;
  throughput: Array<{week: string; introduced: number; minutes: number; retention: Rate; retained_per_hour: number | null}>;
  media: Array<{
    type: string;
    blocks: number;
    with: {concepts: number} & Rate;
    without: {concepts: number} & Rate;
    experiments: Array<{name: string; difference: {retention: number; low: number; high: number} | null; enough: boolean}>;
    ready: boolean;
  }>;
}

/** The examiner's checkups: the score on questions the tutor never saw, beside what memory expected. */
export interface Checkups {
  checkups: number;
  score: Rate;
  expected: number | null;
  score_where_expected: Rate;
  gap: number | null;
  by_concept?: Array<{concept: string; asked: number; right: number; aims: string[]; last_checkup: string; last_asked: number; last_right: number}>;
}

export interface PredictionBin {
  from: number;
  to: number;
  n: number;
  predicted: number | null;
  actual: number | null;
}

/** How well the tutor's predictions matched what happened, beside a formula's. Brier: lower is better. */
export interface Predictions {
  n: number;
  tutor: {brier: number | null; bins: PredictionBin[]};
  formula: {brier: number | null; bins: PredictionBin[]};
  skill: number | null;
  by_week: Array<{week: string; n: number; tutor_brier: number | null; formula_brier: number | null}>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : {'content-type': 'application/json'},
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
  let parsed: Record<string, unknown>;
  try {
    parsed = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new ApiError(`the server answered ${response.status}`, 1, response.status, {});
  }
  if (parsed['ok'] !== true) throw new ApiError(String(parsed['error'] ?? 'something went wrong'), Number(parsed['code'] ?? 1), response.status, parsed);
  return parsed as T;
}

export const get = <T,>(path: string) => api<T>('GET', path);
export const post = <T,>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});

export const enc = encodeURIComponent;

// --- the chat (M28, M29) ---------------------------------------------------------------------

/** What the chat button would talk about: the lesson on screen, or a question answered on it. */
export interface ChatAbout {
  target: 'lesson' | 'attempt';
  ref: string;
  /** Shown as "About: …". */
  about: string;
}

export interface ChatMessage {
  seq: number;
  role: 'learner' | 'tutor';
  text: string;
  at: string;
  model: string | null;
  seconds: number | null;
  error: string | null;
  reaction: string | null;
  /** Marked wrong, a reply is a flag for the tutor (M31), with its answer once written. */
  flag: {id: string; reply: string | null; resolved: string | null} | null;
}

export interface ChatDetail {
  id: string;
  target: 'lesson' | 'attempt';
  lesson_id: string | null;
  attempt_id: string | null;
  question_id: string | null;
  started: string;
  changed: string;
  seconds: number;
  about: string;
  messages: ChatMessage[];
}

export interface ChatStreamHandlers {
  onStart(chat: string, message: ChatMessage): void;
  onDelta(text: string): void;
  onDone(chat: ChatDetail, reply: ChatMessage): void;
}

/**
 * Send a chat message and read the reply as it streams (server-sent events on the POST's own
 * response). A refusal comes back as an ordinary error envelope, thrown as an ApiError.
 */
export async function streamChat(path: string, body: unknown, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {'content-type': 'application/json', accept: 'text/event-stream'},
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : {signal}),
  });
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = (await response.json()) as Record<string, unknown>;
    } catch {
      // Reported below.
    }
    throw new ApiError(String(parsed['error'] ?? `the server answered ${response.status}`), Number(parsed['code'] ?? 1), response.status, parsed);
  }
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  const handle = (block: string) => {
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data += line.slice(6);
    }
    if (data === '') return;
    const value = JSON.parse(data) as Record<string, any>;
    if (event === 'start') handlers.onStart(value['chat'], value['message']);
    else if (event === 'delta') handlers.onDelta(String(value['text'] ?? ''));
    else if (event === 'done') handlers.onDone(value['chat'], value['message']);
    else if (event === 'error') throw new ApiError(String(value['error'] ?? 'something went wrong'), 1, 500, value);
  };
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    pending += decoder.decode(read.value, {stream: true});
    let at: number;
    while ((at = pending.indexOf('\n\n')) >= 0) {
      handle(pending.slice(0, at));
      pending = pending.slice(at + 2);
    }
  }
  if (pending.trim() !== '') handle(pending);
}
