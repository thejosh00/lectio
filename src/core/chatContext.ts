/**
 * What the chat's model reads for one turn (M28, PLAN.md §20): the material the chat is about,
 * the conversation so far, and the learner's new message, as one text on stdin.
 *
 * Pure, so a test can read exactly what the model would see without running one. What goes
 * into the material is decided in `src/db/chats.ts`; this only lays it out.
 */

export interface ChatBlock {
  type: string;
  text: string;
}

export interface ChatQuestion {
  prompt: string;
  type: string;
  /** What the learner was shown to choose from or fill in, as the question type gives it. */
  shown: string;
  /** The learner's answer, as stored. */
  answer: string;
  /** 1 right, 0 wrong, between for partly; null while a free response waits for a self-grade. */
  score: number | null;
  key: string;
  explanation: string;
  /** Why the option they picked was wrong, when the question says. */
  why: string | null;
}

/** One of the concepts the chat is about, and how it stands with the learner (M30). */
export interface ChatConcept {
  title: string;
  summary: string;
  /** Chance they'd recall it today, 0–1, from their memory of it; null before any review. */
  recall: number | null;
  /** The day they last met it in a review, or null. Met today, the recall chance says nothing. */
  last_met: string | null;
  /** Times they forgot it after knowing it. */
  lapses: number;
}

/** A question on these concepts they recently got wrong or partly wrong (M30). */
export interface ChatMiss {
  prompt: string;
  answer: string;
  key: string;
  day: string;
}

export interface ChatMaterial {
  /** The learner's local date. */
  today: string;
  subject: {title: string; goal: string};
  lesson: {title: string; objectives: string[]; blocks: ChatBlock[]} | null;
  question: ChatQuestion | null;
  /** M30. The tutor's notes on how this learner learns, as the learner can read and edit them. */
  notes: string;
  /** M30. The concepts the lesson or question is about. */
  concepts: ChatConcept[];
  /** M30. Recent misses on those concepts, newest first. */
  misses: ChatMiss[];
  /** M30. The subject's syllabus in order, and whether each has been taught, so a reply can say what comes later. */
  syllabus: Array<{title: string; taught: boolean}>;
}

export interface ChatTurn {
  role: 'learner' | 'tutor';
  text: string;
}

const verdict = (score: number | null) => (score === null ? 'not graded yet' : score >= 1 ? 'right' : score > 0 ? 'partly right' : 'wrong');

export function materialText(material: ChatMaterial): string {
  const out: string[] = [`## Subject: ${material.subject.title}`];
  if (material.subject.goal.trim() !== '') out.push(`The learner's goal: ${material.subject.goal.trim()}`);
  if (material.question !== null) {
    const q = material.question;
    out.push(
      '',
      '## The question they answered',
      q.prompt,
      '',
      `Type: ${q.type}`,
      ...(q.shown === '' ? [] : ['What they were shown:', q.shown]),
      `Their answer: ${q.answer}`,
      `It was ${verdict(q.score)}.`,
      `The answer: ${q.key}`,
      `Explanation: ${q.explanation}`,
      ...(q.why === null ? [] : [`Why their pick was wrong: ${q.why}`]),
    );
  }
  if (material.notes.trim() !== '') out.push('', '## How this learner learns (the tutor\'s notes)', material.notes.trim());
  if (material.concepts.length > 0) {
    out.push('', '## The concepts, and how they stand with this learner');
    for (const c of material.concepts) {
      const recall = c.last_met === null || c.recall === null ? 'not reviewed yet' : c.last_met === material.today ? 'met today' : `last met ${c.last_met}; about ${Math.round(c.recall * 100)}% likely to recall it today`;
      out.push(`- ${c.title}${c.summary === '' ? '' : `: ${c.summary}`} (${recall}${c.lapses > 0 ? `; forgotten ${c.lapses} time${c.lapses === 1 ? '' : 's'} after knowing it` : ''})`);
    }
  }
  if (material.misses.length > 0) {
    out.push('', '## What they recently got wrong on these concepts');
    for (const m of material.misses) out.push(`- ${m.day}: ${m.prompt}\n  Their answer: ${m.answer}. The answer: ${m.key}.`);
  }
  if (material.lesson !== null) {
    const l = material.lesson;
    out.push('', material.question === null ? `## The lesson: ${l.title}` : `## The lesson that taught it: ${l.title}`);
    if (l.objectives.length > 0) out.push('Objectives:', ...l.objectives.map(o => `- ${o}`));
    l.blocks.forEach((block, i) => out.push('', `### Block ${i + 1} (${block.type})`, block.text));
  }
  if (material.syllabus.length > 0) {
    out.push('', '## The syllabus, in order');
    for (const c of material.syllabus) out.push(`- ${c.title}${c.taught ? '' : ' (not taught yet)'}`);
  }
  return out.join('\n');
}

/** The whole stdin for one turn. */
export function chatPrompt(material: ChatMaterial, transcript: readonly ChatTurn[], message: string): string {
  const out = ['# The material', '', materialText(material), ''];
  if (transcript.length > 0) {
    out.push('# The conversation so far', '');
    for (const turn of transcript) out.push(`**${turn.role === 'learner' ? 'Learner' : 'You'}:** ${turn.text}`, '');
  }
  out.push('# Their new message', '', message, '', '---', 'Reply to their new message.');
  return out.join('\n');
}
