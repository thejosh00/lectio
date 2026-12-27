/**
 * The learner's chat (M28, PLAN.md §20): conversations about one lesson, or about one question the
 * learner has answered (its attempt). The model that answers is run by `src/server/chat.ts`; this
 * keeps the transcript and decides what a chat may be about.
 *
 * What a chat may never touch is decided here, not in the page: a checkup question, a question the
 * learner hasn't answered, and anything at all while a checkup is open (I5's spirit for the learner:
 * a checkup is answered without help).
 */
import {blockType} from '../blocks/index.ts';
import {chatPrompt, type ChatBlock, type ChatConcept, type ChatMaterial, type ChatMiss, type ChatQuestion, type ChatTurn} from '../core/chatContext.ts';
import {AppError, EXIT_USAGE, notFound, usageError} from '../core/errors.ts';
import type {Attempt, Feedback, Lesson, Quiz} from '../core/types.ts';
import {addFeedback} from './feedback.ts';
import {questionType} from '../questions/index.ts';
import {attemptFromRow, getAttempt, latestAttempt, outcomeOf, type AttemptRow} from './attemptRows.ts';
import type {Ctx} from './context.ts';
import {blocksOf, getLesson} from './lessons.ts';
import {listConcepts} from './concepts.ts';
import {memoryOf} from './memory.ts';
import {LEARNER_SCOPE, latestNote} from './notes.ts';
import {armOf} from './experiments.ts';
import {getQuestion, revealOf} from './questions.ts';
import {isExpired} from './quizzes.ts';
import {resolveId} from './refs.ts';
import {getSetting} from './settings.ts';
import {getSubject} from './subjects.ts';

export const CHAT_TARGETS = ['lesson', 'attempt'] as const;
export type ChatTarget = (typeof CHAT_TARGETS)[number];

/** The longest message the learner may send, in characters. */
export const CHAT_MESSAGE_MAX = 4000;

export interface Chat {
  id: string;
  subject_id: string;
  target: ChatTarget;
  lesson_id: string | null;
  attempt_id: string | null;
  question_id: string | null;
  started: string;
  changed: string;
  /** Seconds the learner had the panel open on it (M29). */
  seconds: number;
}

export interface ChatMessage {
  seq: number;
  role: 'learner' | 'tutor';
  text: string;
  at: string;
  model: string | null;
  seconds: number | null;
  error: string | null;
  /** The learner's tap on a reply: 'helpful' or 'wrong' (M29). */
  reaction: string | null;
  /** A reply marked wrong is a flag for the tutor (M31): it, and the tutor's answer once there is one. */
  flag: {id: string; reply: string | null; resolved: string | null} | null;
}

export const CHAT_REACTIONS = ['helpful', 'wrong'] as const;

export interface ChatDetail extends Chat {
  /** What the chat is about, for the panel's "About: …". */
  about: string;
  messages: ChatMessage[];
}

const refusedChat = (message: string) => new AppError(message, EXIT_USAGE, {refused: true}, 403);

export function requireChatOn(ctx: Ctx): void {
  if (getSetting(ctx.db, 'chat') === 'off') throw refusedChat('the chat is off; turn it on with "lectio settings set chat on"');
}

/** While a checkup is open, the chat answers nothing: a checkup is done without help. */
export function refuseWhileCheckupOpen(ctx: Ctx): void {
  const open = (ctx.db.query("SELECT * FROM quizzes WHERE kind = 'exam' AND state = 'open'").all() as Quiz[]).filter(quiz => !isExpired(ctx, quiz));
  if (open.length > 0) throw refusedChat('finish the checkup first: it is done without help, so the chat waits until it is finished');
}

function attemptTarget(ctx: Ctx, ref: string): Attempt {
  const attempt = getAttempt(ctx, resolveId(ctx, 'attempt', ref));
  if (attempt === undefined) throw notFound(`no answer "${ref}"`);
  const question = getQuestion(ctx, attempt.question_id);
  if (attempt.context === 'exam' || question === undefined || question.status === 'exam') throw refusedChat('a checkup question is answered without help, and the chat never sees one');
  if (attempt.void) throw refusedChat('that answer was voided with its question');
  return attempt;
}

function lessonTarget(ctx: Ctx, ref: string): Lesson {
  const lesson = getLesson(ctx, resolveId(ctx, 'lesson', ref));
  if (lesson === undefined) throw notFound(`no lesson "${ref}"`);
  return lesson;
}

/** Start a chat about a lesson or an answered question. */
export function openChat(ctx: Ctx, input: {target: string | undefined; ref: string | undefined}): Chat {
  requireChatOn(ctx);
  refuseWhileCheckupOpen(ctx);
  const target = input.target as ChatTarget;
  if (!CHAT_TARGETS.includes(target)) throw usageError(`a chat is about a lesson or an answer: target must be ${CHAT_TARGETS.join(' or ')}`);
  const ref = input.ref ?? '';
  let row: Omit<Chat, 'id' | 'started' | 'changed' | 'seconds'>;
  if (target === 'lesson') {
    const lesson = lessonTarget(ctx, ref);
    row = {subject_id: lesson.subject_id, target, lesson_id: lesson.id, attempt_id: null, question_id: null};
  } else {
    const attempt = attemptTarget(ctx, ref);
    const question = getQuestion(ctx, attempt.question_id)!;
    row = {subject_id: question.subject_id, target, lesson_id: question.lesson_id ?? attempt.lesson_id, attempt_id: attempt.id, question_id: question.id};
  }
  const chat: Chat = {id: ctx.newId(), ...row, started: ctx.now(), changed: ctx.now(), seconds: 0};
  ctx.db
    .query('INSERT INTO chats (id, subject_id, target, lesson_id, attempt_id, question_id, started, changed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(chat.id, chat.subject_id, chat.target, chat.lesson_id, chat.attempt_id, chat.question_id, chat.started, chat.changed);
  ctx.event('chat', chat.id, {kind: 'opened', target: chat.target});
  return chat;
}

export function getChat(ctx: Ctx, id: string): Chat | undefined {
  return (ctx.db.query('SELECT * FROM chats WHERE id = ?').get(id) as Chat | null) ?? undefined;
}

export function resolveChat(ctx: Ctx, ref: string | undefined): Chat {
  const id = ref?.trim() ?? '';
  const exact = id === '' ? undefined : getChat(ctx, id);
  if (exact !== undefined) return exact;
  const matches = id === '' ? [] : (ctx.db.query('SELECT id FROM chats WHERE id LIKE ? LIMIT 2').all(`${id}%`) as Array<{id: string}>);
  if (matches.length === 1) return getChat(ctx, matches[0]!.id)!;
  if (matches.length > 1) throw usageError(`"${id}" matches more than one chat; give more of its id`);
  throw notFound(`no chat "${ref}"`);
}

/** The note a flag on reply `seq` carries; how a flag is found again. */
const flagNote = (seq: number, text: string) => `Reply ${seq}: ${text.length > 300 ? `${text.slice(0, 299)}…` : text}`;
const flagSeq = (note: string) => Number(/^Reply (\d+):/.exec(note)?.[1] ?? NaN);

function flagsOf(ctx: Ctx, chatId: string): Map<number, Feedback> {
  const rows = ctx.db.query("SELECT * FROM feedback WHERE target = 'chat' AND target_id = ? AND kind = 'wrong' ORDER BY at").all(chatId) as Feedback[];
  return new Map(rows.map(f => [flagSeq(f.note), f]));
}

export function messagesOf(ctx: Ctx, chatId: string): ChatMessage[] {
  const flags = flagsOf(ctx, chatId);
  const rows = ctx.db.query('SELECT seq, role, text, at, model, seconds, error, reaction FROM chat_messages WHERE chat_id = ? ORDER BY seq').all(chatId) as Array<Omit<ChatMessage, 'flag'>>;
  return rows.map(m => {
    const f = flags.get(m.seq);
    return {...m, flag: f === undefined ? null : {id: f.id, reply: f.reply, resolved: f.resolved}};
  });
}

export function addMessage(ctx: Ctx, chat: Chat, message: {role: 'learner' | 'tutor'; text: string; model?: string | null; seconds?: number | null; error?: string | null}): ChatMessage {
  const seq = ((ctx.db.query('SELECT MAX(seq) AS n FROM chat_messages WHERE chat_id = ?').get(chat.id) as {n: number | null}).n ?? 0) + 1;
  const row: ChatMessage = {seq, role: message.role, text: message.text, at: ctx.now(), model: message.model ?? null, seconds: message.seconds ?? null, error: message.error ?? null, reaction: null, flag: null};
  ctx.db
    .query('INSERT INTO chat_messages (chat_id, seq, role, text, at, model, seconds, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(chat.id, row.seq, row.role, row.text, row.at, row.model, row.seconds, row.error);
  ctx.db.query('UPDATE chats SET changed = ? WHERE id = ?').run(row.at, chat.id);
  ctx.event('chat', chat.id, {kind: 'message', seq: row.seq, role: row.role});
  return row;
}

/** The learner's tap on a reply; tapping the same one again takes it back. */
export function reactTo(ctx: Ctx, chat: Chat, seq: number, kind: string | undefined): ChatMessage {
  const message = messagesOf(ctx, chat.id).find(m => m.seq === seq);
  if (message === undefined || message.role !== 'tutor') throw notFound(`chat ${chat.id} has no reply ${seq}`);
  const reaction = kind === undefined || kind === '' || kind === 'none' ? null : kind;
  if (reaction !== null && !(CHAT_REACTIONS as readonly string[]).includes(reaction)) throw usageError(`a reply is ${CHAT_REACTIONS.join(' or ')}`);
  ctx.db.query('UPDATE chat_messages SET reaction = ? WHERE chat_id = ? AND seq = ?').run(reaction, chat.id, seq);
  ctx.event('chat', chat.id, {kind: 'reaction', seq, reaction});
  // Wrong is a flag the tutor must answer (M31); taken back before it answers, the flag goes too.
  if (reaction === 'wrong' && message.flag === null) addFeedback(ctx, {target: 'chat', target_id: chat.id, kind: 'wrong', note: flagNote(seq, message.text)});
  if (reaction !== 'wrong' && message.flag !== null && message.flag.resolved === null) ctx.db.query('DELETE FROM feedback WHERE id = ?').run(message.flag.id);
  return messagesOf(ctx, chat.id).find(m => m.seq === seq)!;
}

/** Time the panel was open on a chat, added up. One report counts at most ten minutes. */
export function addSeconds(ctx: Ctx, chat: Chat, seconds: unknown): number {
  const n = typeof seconds === 'number' && Number.isFinite(seconds) ? Math.min(Math.max(seconds, 0), 600) : NaN;
  if (Number.isNaN(n)) throw usageError('"seconds" must be a number');
  ctx.db.query('UPDATE chats SET seconds = seconds + ? WHERE id = ?').run(Math.round(n * 10) / 10, chat.id);
  return (ctx.db.query('SELECT seconds FROM chats WHERE id = ?').get(chat.id) as {seconds: number}).seconds;
}

/** A message the learner may send: trimmed, not empty, not huge. */
export function checkMessage(text: string | undefined): string {
  const clean = text?.trim() ?? '';
  if (clean === '') throw usageError('say what you want to ask: the message is empty');
  if (clean.length > CHAT_MESSAGE_MAX) throw usageError(`the message is ${clean.length} characters; keep it under ${CHAT_MESSAGE_MAX}`);
  return clean;
}

function aboutOf(ctx: Ctx, chat: Chat): string {
  if (chat.target === 'attempt' && chat.question_id !== null) return getQuestion(ctx, chat.question_id)?.prompt ?? 'a question';
  return chat.lesson_id === null ? 'a lesson' : (getLesson(ctx, chat.lesson_id)?.title ?? 'a lesson');
}

export function chatDetail(ctx: Ctx, chat: Chat): ChatDetail {
  return {...chat, about: aboutOf(ctx, chat), messages: messagesOf(ctx, chat.id)};
}

/** Chats about a lesson or a question, newest first. */
export function listChats(ctx: Ctx, filter: {lesson?: string | null; question?: string | null; attempt?: string | null}): ChatDetail[] {
  const where: string[] = [];
  const args: string[] = [];
  if (filter.lesson) {
    where.push("lesson_id = ? AND target = 'lesson'");
    args.push(resolveId(ctx, 'lesson', filter.lesson));
  }
  if (filter.question) {
    where.push('question_id = ?');
    args.push(resolveId(ctx, 'question', filter.question));
  }
  if (filter.attempt) {
    const attempt = getAttempt(ctx, resolveId(ctx, 'attempt', filter.attempt));
    where.push('question_id = ?');
    args.push(attempt?.question_id ?? '');
  }
  const rows = ctx.db.query(`SELECT * FROM chats${where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`} ORDER BY changed DESC LIMIT 50`).all(...args) as Chat[];
  return rows.map(chat => chatDetail(ctx, chat));
}

// --- what the model reads --------------------------------------------------------------

/** A lesson's blocks as text, as the learner sees them (their arm only), inline checks they haven't answered left blank. */
function lessonBlocks(ctx: Ctx, lesson: Lesson): ChatBlock[] {
  const arm = armOf(ctx, lesson.id);
  return blocksOf(ctx, lesson.id)
    .filter(block => block.arm === null || block.arm === arm)
    .map(block => {
      if (block.type === 'question' && typeof block.body['question_id'] === 'string') {
        const question = getQuestion(ctx, block.body['question_id']);
        const attempt = question === undefined ? undefined : latestAttempt(ctx, question.id, {lessonId: lesson.id});
        if (question === undefined || attempt === undefined) return {type: 'check', text: "An inline check the learner hasn't answered yet. Don't discuss it or hint at its answer."};
        return {type: 'check', text: questionText(ctx, attempt)};
      }
      const type = blockType(block.type);
      return {type: block.type, text: type?.plainText(block.body) ?? `[${block.type}]`};
    });
}

function compact(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function chatQuestion(ctx: Ctx, attempt: Attempt): ChatQuestion {
  const question = getQuestion(ctx, attempt.question_id)!;
  const type = questionType(question.type);
  const outcome = outcomeOf(ctx, attempt, question);
  const reveal = revealOf(question);
  const shown = type === undefined ? {} : type.learnerBody(question.body);
  return {
    prompt: question.prompt,
    type: question.type,
    shown: Object.keys(shown).length === 0 ? '' : JSON.stringify(shown, null, 1),
    answer: compact(attempt.answer),
    score: attempt.score,
    key: reveal.answer_text,
    explanation: reveal.explanation,
    why: outcome.why ?? (outcome.part_whys === null ? null : Object.entries(outcome.part_whys).map(([blank, why]) => `(blank ${blank}) ${why}`).join(' ')),
  };
}

function questionText(ctx: Ctx, attempt: Attempt): string {
  const q = chatQuestion(ctx, attempt);
  return `${q.prompt}\nTheir answer: ${q.answer} (${q.score === null ? 'not graded yet' : q.score >= 1 ? 'right' : q.score > 0 ? 'partly right' : 'wrong'}). The answer: ${q.key}. ${q.explanation}`;
}

/** How much of the learner notes goes in, in characters: enough for how they learn, not a manual. */
const NOTES_MAX = 4000;
/** Recent misses: how many, and how far back. */
const MISSES_MAX = 5;
const MISSES_DAYS = 30;

/** The concepts a chat is about: the question's, else the lesson's. */
function chatConceptIds(ctx: Ctx, chat: Chat): string[] {
  const rows =
    chat.question_id !== null
      ? (ctx.db.query('SELECT concept_id FROM question_concepts WHERE question_id = ?').all(chat.question_id) as Array<{concept_id: string}>)
      : (ctx.db.query('SELECT concept_id FROM lesson_concepts WHERE lesson_id = ?').all(chat.lesson_id ?? '') as Array<{concept_id: string}>);
  return [...new Set(rows.map(r => r.concept_id))];
}

function conceptsOf(ctx: Ctx, ids: readonly string[]): ChatConcept[] {
  return ids
    .map(id => ctx.db.query('SELECT title, summary, position FROM concepts WHERE id = ?').get(id) as {title: string; summary: string; position: number} | null)
    .map((row, i) => ({row, id: ids[i]!}))
    .filter((c): c is {row: {title: string; summary: string; position: number}; id: string} => c.row !== null)
    .sort((a, b) => a.row.position - b.row.position)
    .map(({row, id}) => {
      const memory = memoryOf(ctx, id);
      return {title: row.title, summary: row.summary, recall: memory === null ? null : Math.round(memory.recall_now * 100) / 100, last_met: memory === null ? null : ctx.dayOf(memory.last_review), lapses: memory?.lapses ?? 0};
    });
}

/** Their latest wrong or partly wrong answers on these concepts: never a checkup's, never a voided one, never the one being talked about. */
function missesOn(ctx: Ctx, ids: readonly string[], except: string | null): ChatMiss[] {
  if (ids.length === 0) return [];
  const since = new Date(Date.parse(ctx.now()) - MISSES_DAYS * 86_400_000).toISOString();
  const rows = ctx.db
    .query(
      `SELECT DISTINCT a.* FROM attempts a JOIN question_concepts qc ON qc.question_id = a.question_id
       WHERE qc.concept_id IN (${ids.map(() => '?').join(', ')}) AND a.context != 'exam' AND a.void = 0
         AND a.score IS NOT NULL AND a.score < 1 AND a.at >= ? AND a.id != ?
       ORDER BY a.at DESC LIMIT ?`,
    )
    .all(...ids, since, except ?? '', MISSES_MAX) as AttemptRow[];
  return rows.flatMap(row => {
    const attempt = attemptFromRow(row);
    const question = getQuestion(ctx, attempt.question_id);
    if (question === undefined || question.status === 'exam') return [];
    return [{prompt: question.prompt, answer: compact(attempt.answer), key: revealOf(question).answer_text, day: ctx.dayOf(attempt.at)}];
  });
}

export function chatMaterial(ctx: Ctx, chat: Chat): ChatMaterial {
  const subject = getSubject(ctx, chat.subject_id)!;
  const lesson = chat.lesson_id === null ? undefined : getLesson(ctx, chat.lesson_id);
  const attempt = chat.attempt_id === null ? undefined : getAttempt(ctx, chat.attempt_id);
  const ids = chatConceptIds(ctx, chat);
  const notes = latestNote(ctx, LEARNER_SCOPE)?.body ?? '';
  return {
    today: ctx.today(),
    subject: {title: subject.title, goal: subject.goal},
    lesson: lesson === undefined ? null : {title: lesson.title, objectives: lesson.objectives, blocks: lessonBlocks(ctx, lesson)},
    question: attempt === undefined ? null : chatQuestion(ctx, attempt),
    notes: notes.length > NOTES_MAX ? `${notes.slice(0, NOTES_MAX)}…` : notes,
    concepts: conceptsOf(ctx, ids),
    misses: missesOn(ctx, ids, chat.attempt_id),
    syllabus: listConcepts(ctx, subject.id)
      .filter(c => c.status !== 'retired')
      .map(c => ({title: c.title, taught: c.status === 'introduced' || c.status === 'known'})),
  };
}

/** The stdin for the next turn: the material, the transcript (failed replies left out), and the new message. */
export function promptFor(ctx: Ctx, chat: Chat, message: string): string {
  // A reply marked wrong goes back with the mark, and the tutor's correction once it has written one.
  const transcript: ChatTurn[] = messagesOf(ctx, chat.id)
    .filter(m => m.error === null)
    .map(m => {
      if (m.role !== 'tutor' || m.flag === null) return {role: m.role, text: m.text};
      const correction = m.flag.reply === null ? '' : ` The tutor's answer to that: ${m.flag.reply}`;
      return {role: m.role, text: `${m.text}\n\n(The learner marked this reply wrong.${correction})`};
    });
  return chatPrompt(chatMaterial(ctx, chat), transcript, message);
}

// --- for the tutor (M31) ------------------------------------------------------------------------

/** A chat as the tutor reads it in its context: what it was about, its concepts, and every message. */
export interface TutorChat {
  id: string;
  subject_id: string;
  target: ChatTarget;
  lesson_id: string | null;
  question_id: string | null;
  about: string;
  concepts: string[];
  started: string;
  seconds: number;
  messages: Array<{seq: number; role: 'learner' | 'tutor'; text: string; error: string | null; reaction: string | null; flag_id: string | null}>;
}

/** Chats with a message since `since`, oldest first; one subject's, or every subject's. */
export function chatsSince(ctx: Ctx, since: string, subjectId?: string): TutorChat[] {
  const rows = ctx.db
    .query(`SELECT * FROM chats WHERE changed >= ?${subjectId === undefined ? '' : ' AND subject_id = ?'} ORDER BY started`)
    .all(...(subjectId === undefined ? [since] : [since, subjectId])) as Chat[];
  return rows.map(chat => {
    const keys = chatConceptIds(ctx, chat).map(id => (ctx.db.query('SELECT key FROM concepts WHERE id = ?').get(id) as {key: string} | null)?.key ?? id);
    return {
      id: chat.id,
      subject_id: chat.subject_id,
      target: chat.target,
      lesson_id: chat.lesson_id,
      question_id: chat.question_id,
      about: aboutOf(ctx, chat),
      concepts: keys,
      started: chat.started,
      seconds: chat.seconds,
      messages: messagesOf(ctx, chat.id).map(m => ({seq: m.seq, role: m.role, text: m.text, error: m.error, reaction: m.reaction, flag_id: m.flag?.id ?? null})),
    };
  });
}

/** Where a flag on a chat reply points: the reply, what the learner had asked, and what the chat was about. */
export function chatFlagAbout(ctx: Ctx, f: Pick<Feedback, 'target_id' | 'note'>): Record<string, unknown> {
  const chat = getChat(ctx, f.target_id);
  if (chat === undefined) return {chat_id: f.target_id};
  const seq = flagSeq(f.note);
  const messages = messagesOf(ctx, chat.id);
  const reply = messages.find(m => m.seq === seq);
  const asked = messages.filter(m => m.role === 'learner' && m.seq < seq).at(-1);
  return {chat_id: chat.id, seq, target: chat.target, lesson_id: chat.lesson_id, question_id: chat.question_id, about: aboutOf(ctx, chat), learner_asked: asked?.text ?? null, reply: reply?.text ?? null};
}
