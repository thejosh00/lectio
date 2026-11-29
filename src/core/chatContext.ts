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

export interface ChatMaterial {
  subject: {title: string; goal: string};
  lesson: {title: string; objectives: string[]; blocks: ChatBlock[]} | null;
  question: ChatQuestion | null;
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
  if (material.lesson !== null) {
    const l = material.lesson;
    out.push('', material.question === null ? `## The lesson: ${l.title}` : `## The lesson that taught it: ${l.title}`);
    if (l.objectives.length > 0) out.push('Objectives:', ...l.objectives.map(o => `- ${o}`));
    l.blocks.forEach((block, i) => out.push('', `### Block ${i + 1} (${block.type})`, block.text));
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
