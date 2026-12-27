/** What a browser test starts from. Generic content only: nothing personal belongs in fixtures. */
import {chmodSync, copyFileSync, mkdirSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {answerQ, ownershipLesson, ownershipQuiz, rustSubject, startRun, submitLesson, submitQuiz} from '../helpers/fixtures.ts';
import type {Instance} from '../helpers/instance.ts';
import {setSetting} from '../../src/db/settings.ts';

const TUTOR = {as: 'agent:tutor'};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const LONG_LINE = `let value = ${'some_function_with_a_long_name('.repeat(6)}1${')'.repeat(6)};`;
// Real lessons fence code inside text and prompts too, and on a phone that once pushed the whole page sideways.
const FENCE = `\`\`\`python\n${LONG_LINE}\n\`\`\``;
// A wide formula scrolls in its own box, and KaTeX's hidden copy for screen readers has to stay in there with it.
const WIDE_MATH = `$$A = \\begin{pmatrix} ${Array.from({length: 12}, (_, i) => `a_{${i}}`).join(' & ')} \\\\ ${Array.from({length: 12}, (_, i) => `b_{${i}}`).join(' & ')} \\end{pmatrix}$$`;
const LONG_WORD = `https://example.com/${'a-very-long-path-segment/'.repeat(8)}`;
const WIDE_TABLE = `| ${Array.from({length: 9}, (_, i) => `Column number ${i}`).join(' | ')} |\n|${' --- |'.repeat(9)}\n| ${Array.from({length: 9}, () => 'a value that takes room').join(' | ')} |`;
const DIAGRAM = 'flowchart TD\n  engine[Engine] --> gearbox[Transmission] --> shaft[Driveshaft]\n  shaft --> diff[Differential] --> wheels[Wheels]';
const WIDE_DIAGRAM = `flowchart LR\n  ${Array.from({length: 9}, (_, i) => `n${i}[Long step name ${i}]`).join(' --> ')}`;
const ANIMATION = `<canvas id="c" width="340" height="200"></canvas>
<script>
  const g = document.getElementById('c').getContext('2d');
  lectio.animate(t => {
    g.fillStyle = lectio.theme.paper; g.fillRect(0, 0, 340, 200);
    g.fillStyle = lectio.theme.focus; g.fillRect(20 + t * 30, 80, 40, 40);
  }, {duration: 1});
</script>`;
const WIDGET_QUESTION = `<button id="go">Set it</button>
<script>document.getElementById('go').onclick = () => lectio.answer({value: {threshold: 120}, score: 1});</script>`;

const common = {aim: 'understand', difficulty: 2, concepts: ['ownership'], explanation: 'One owner at a time.'};

/** A question of every type lectio can ask, each answered through the page by `answer` in quiz.pw.ts. */
export const everyQuestion = [
  {...common, explanation: `One owner at a time.\n\n${FENCE}`, type: 'multiple_choice', prompt: `Pick the owner rule for this.\n\n${FENCE}`, body: {choices: [{id: 'one', md: 'One owner'}, {id: 'two', md: 'Two owners', misconception: 'many-owners', why: 'Two would free twice.'}], answer: 'one', shuffle: false}},
  {...common, type: 'multi_select', prompt: 'Which of these own their data?', body: {choices: [{id: 'string', md: '`String`'}, {id: 'vec', md: '`Vec<u8>`'}, {id: 'ref', md: '`&str`', misconception: 'refs-own', why: 'It borrows.'}], answer: ['string', 'vec'], shuffle: false}},
  {...common, type: 'numeric', prompt: 'How many owners can a value have?', body: {answer: 1, tolerance: 0}},
  {...common, type: 'short_text', prompt: `What frees the value? \`${LONG_LINE}\``, body: {accept: ['owner', 'the owner']}},
  {...common, type: 'cloze', prompt: 'Fill in the blank.', body: {text: 'A value has one {{who}} at a time.', blanks: {who: {accept: ['owner'], wrong: [{answer: 'borrower', misconception: 'borrower-owns', why: 'A borrower only looks.'}]}}}},
  {...common, type: 'ordering', prompt: 'Put these in order.', body: {items: [{id: 'a', md: 'Allocate'}, {id: 'b', md: 'Move'}, {id: 'c', md: 'Drop'}], answer: ['a', 'b', 'c']}},
  {...common, type: 'matching', prompt: 'Match each to what it does.', body: {left: [{id: 'l1', md: 'Move'}, {id: 'l2', md: 'Borrow'}], right: [{id: 'r1', md: 'Takes ownership'}, {id: 'r2', md: 'Takes a reference'}], answer: {l1: 'r1', l2: 'r2'}}},
  {...common, type: 'free_response', prompt: 'Why is there no garbage collector?', body: {model_answer: 'The compiler knows where each owner ends.', rubric: ['one owner', 'drop at end of scope']}},
  {...common, type: 'widget', aim: 'apply', difficulty: 3, prompt: 'Use the widget.', body: {html: WIDGET_QUESTION, height: 200, alt: 'a button that sets a threshold'}},
];

/** A block of every type lectio can render, with the wide content that breaks a phone layout. */
export async function everyBlock(lc: Instance) {
  const pixel = join(lc.dir, 'pixel.png');
  writeFileSync(pixel, PNG);
  const asset = await lc.j(['asset', 'put', pixel], TUTOR);
  if (asset.code !== 0) throw new Error(`asset: ${asset.stdout}`);
  const on = {concepts: ['ownership']};
  return [
    {...on, type: 'markdown', approach: 'explanation', body: {md: `Every value has one **owner**: $e^{i\\pi} + 1 = 0$.\n\n$$\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6} + \\frac{a_1 b_1 + a_2 b_2 + a_3 b_3 + a_4 b_4 + a_5 b_5}{c_1 d_1 + c_2 d_2 + c_3 d_3}$$\n\nA long link: ${LONG_WORD}\n\n${WIDE_TABLE}\n\n${FENCE}\n\nInline, too: \`${LONG_LINE}\`\n\n${WIDE_MATH}`}},
    {...on, type: 'callout', approach: 'misconception', body: {kind: 'pitfall', md: `\`let s2 = s1\` does not copy. ${LONG_WORD}\n\n${FENCE}`}},
    {...on, type: 'code', approach: 'worked_example', body: {lang: 'rust', source: LONG_LINE, output: LONG_LINE}},
    {...on, type: 'question', approach: 'retrieval', body: {ref: 'q1'}},
    {...on, type: 'image', approach: 'visual', body: {asset: asset.json.asset.id, alt: 'one pixel standing in for a photo', caption: 'A picture'}},
    {...on, type: 'diagram', approach: 'visual', body: {mermaid: DIAGRAM, alt: 'Power flows from the engine to the wheels.', caption: 'From engine to wheels'}},
    {...on, type: 'diagram', approach: 'visual', body: {mermaid: WIDE_DIAGRAM, alt: 'Nine steps in a long line.', caption: 'A wide one'}},
    {...on, type: 'steps', approach: 'step_through', body: {alt: 's1 owns the buffer, then s2 does', frames: [{mermaid: 'flowchart TD\n  s1["s1 owns the buffer"]', caption: 'Before the move.', ask: 'After the move, who owns it?'}, {mermaid: 'flowchart TD\n  s1 --> s2["s2 owns the buffer"]', caption: 'After the move.'}]}},
    {...on, type: 'widget', approach: 'animation', body: {kind: 'animation', html: ANIMATION, height: 220, alt: 'a square moves right', duration: 1, steps: [{at: 0, caption: 'It starts at the left.'}]}},
  ];
}

/** Asked line by line, each blank with a slip foreseen (#13); the third line's why is wide, the fourth has two blanks. */
export const linesQuestion = {
  ...common,
  type: 'cloze',
  prompt: 'The dot is `img[80, 200]`, and it moves 25 right and 60 down. Fill in each line.',
  body: {
    text: '1. $x$ = {{x}}\n\n2. $y$ = {{y}}\n\n3. New column = {{col}}\n\n4. It lands at row {{row}} of {{rows}} rows.',
    blanks: {
      x: {accept: ['200'], wrong: [{answer: '80', misconception: 'xy-for-row-col', why: '$x$ counts columns, and the column is the **second** index.'}]},
      y: {accept: ['80'], wrong: [{answer: '200', misconception: 'xy-for-row-col', why: '$y$ counts rows, and the row is the first index.'}]},
      col: {accept: ['225'], wrong: [{regex: '1[0-9]{2}', misconception: 'shift-crossed', why: `The column moves by the shift in $x$. \`${LONG_LINE}\``}]},
      row: {accept: ['140'], wrong: [{answer: '105', why: 'That added the shift in $x$ to the row.'}]},
      rows: {accept: ['480'], wrong: [{answer: '640', misconception: 'size-is-rows-first', why: 'OpenCV sizes are width first.'}]},
    },
  },
  explanation: 'Rows go down and columns go right.',
};

async function subjectAndRun(lc: Instance) {
  const subject = await rustSubject(lc);
  return {subject, run: await startRun(lc)};
}

async function ok<T extends {code: number; stdout: string}>(what: string, result: Promise<T>): Promise<T> {
  const done = await result;
  if (done.code !== 0) throw new Error(`${what}: ${done.stdout}`);
  return done;
}

let later: {subject: string; run: string} | undefined;

/** The chat's `claude` is the tests' fake one, which answers at once with a question back (M29). */
function fakeClaude(lc: Instance): void {
  const dir = join(lc.dir, 'fake-claude');
  mkdirSync(dir, {recursive: true});
  const path = join(dir, 'claude');
  copyFileSync(join(import.meta.dir, '..', 'helpers', 'fake-claude.sh'), path);
  chmodSync(path, 0o755);
  setSetting(lc.db, 'claude_path', path);
}

const CHECKUP_KEYS = ['stack-vs-heap', 'ownership', 'moves'];

const KNOTS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'];
const knotQuestion = (key: string) => ({type: 'short_text', aim: 'recall', difficulty: 1, concepts: [key], prompt: `Which knot is ${key}?`, body: {accept: [key]}, explanation: `It is ${key}.`});

export const seeds: Record<string, (lc: Instance) => Promise<unknown>> = {
  empty: async () => ({}),

  /**
   * The daily backup stopped 40 hours ago: one daily file, written that long before the instance's
   * clock. The time is set on the file (a new file would carry today's real time, far ahead of the
   * fixed clock), and the harness runs no background job, so nothing takes a fresh one.
   */
  staleBackup: async lc => {
    const dir = join(lc.dir, 'backups');
    mkdirSync(dir, {recursive: true});
    const written = new Date(Date.parse(lc.clock.now) - 40 * 3_600_000);
    const file = join(dir, 'lectio-2026-09-10.db');
    writeFileSync(file, '');
    utimesSync(file, written, written);
    return {written: written.toISOString()};
  },

  /** The ordinary day: one lesson, one quiz. */
  async lesson(lc) {
    const {subject, run} = await subjectAndRun(lc);
    const lesson = await ok('lesson', submitLesson(lc, subject, run, ownershipLesson()));
    const quiz = await ok('quiz', submitQuiz(lc, subject, run, ownershipQuiz(lesson.json.lesson.id)));
    return {subject, lesson: lesson.json.lesson.id, quiz: quiz.json.quiz.id};
  },

  /** The ordinary day, its lesson finished so the quiz is open, with a chat to answer (M29). */
  async chat(lc) {
    fakeClaude(lc);
    const {subject, run} = await subjectAndRun(lc);
    const lesson = await ok('lesson', submitLesson(lc, subject, run, ownershipLesson()));
    const quiz = await ok('quiz', submitQuiz(lc, subject, run, ownershipQuiz(lesson.json.lesson.id)));
    await ok('finish', lc.j(['finish', lesson.json.lesson.id]));
    return {subject, lesson: lesson.json.lesson.id, quiz: quiz.json.quiz.id};
  },

  /** A chat whose reply the learner marked wrong, answered by the tutor (M31). */
  async 'chat-flagged'(lc) {
    fakeClaude(lc);
    const {subject, run} = await subjectAndRun(lc);
    const lesson = await ok('lesson', submitLesson(lc, subject, run, ownershipLesson()));
    const id = lesson.json.lesson.id as string;
    const chat = (await ok('chat', lc.j(['chat', 'lesson', id, 'So a move copies the pointer?']))).json.chat.id as string;
    const reacted = await fetch(`${lc.url}/api/chats/${chat}/messages/2/react`, {method: 'POST', headers: {authorization: `Bearer ${lc.token('you')}`, 'content-type': 'application/json'}, body: JSON.stringify({kind: 'wrong'})});
    const flag = ((await reacted.json()) as {message: {flag: {id: string}}}).message.flag.id;
    await ok('reply', lc.j(['reply', flag, '--body', 'It copies the pointer, length and capacity; then `s1` can no longer be used, so only one owner frees the buffer.', '--resolved', 'fixed'], TUTOR));
    return {subject, lesson: id};
  },

  /** A checkup from the examiner, waiting to be taken, with the chat able to answer elsewhere. */
  async checkup(lc) {
    fakeClaude(lc);
    setSetting(lc.db, 'exam_min_age_days', '0');
    const {subject, run} = await subjectAndRun(lc);
    const base = ownershipLesson();
    const lesson = await ok('lesson', submitLesson(lc, subject, run, {...base, concepts: CHECKUP_KEYS.map(key => ({key, role: 'new'})), blocks: [...base.blocks, {type: 'markdown', approach: 'explanation', concepts: CHECKUP_KEYS, body: {md: 'Stack, heap, owners and moves.'}}]}));
    await ok('finish', lc.j(['finish', lesson.json.lesson.id]));
    const EXAMINER = {as: 'agent:examiner'};
    const exam = (await ok('exam run', lc.j(['run', 'start'], EXAMINER))).json.run.id as string;
    await ok('exam start', lc.j(['exam', 'start', subject, '--run', exam], EXAMINER));
    const items = CHECKUP_KEYS.map(key => ({question: {type: 'short_text', aim: 'apply', difficulty: 3, concepts: [key], prompt: `Who frees a value, in ${key}?`, body: {accept: ['owner']}, explanation: 'The owner.'}}));
    const submitted = await ok('exam submit', lc.j(['exam', 'submit', subject, '--run', exam, '--file', lc.file('exam.json', {rationale: 'A check.', items})], EXAMINER));
    return {subject, lesson: lesson.json.lesson.id, quiz: submitted.json.quiz.id};
  },

  /**
   * More reviews due than a day holds (#12): "Knots", 5 minutes a day, six concepts learned four
   * days ago and all due. The day holds four answers, so Today offers four and two are put off.
   * The same day as `overloaded()` in tests/e2e/p12-review-budget.test.ts.
   */
  async overloaded(lc) {
    const added = await ok('subject', lc.j(['subject', 'add', 'Knots', '--goal', 'tie the common knots', '--minutes', '5', '--days', 'daily']));
    const subject = added.json.subject.id as string;
    const concepts = [...KNOTS, 'k7'].map((key, i) => ({key, title: `Knot ${key}`, summary: `How to tie ${key}`, prereqs: [], position: i + 1}));
    await ok('concepts', lc.j(['concepts', 'upsert', subject, '--file', lc.file('concepts.json', concepts)], TUTOR));
    const run = await startRun(lc);
    const lesson = await ok('lesson', submitLesson(lc, subject, run, {
      title: 'Six knots',
      objectives: ['Tie each knot'],
      estimated_minutes: 4,
      rationale: 'The first knots.',
      sources: [{title: 'A knot book', url: 'https://example.com/knots'}],
      concepts: KNOTS.map(key => ({key, role: 'new'})),
      blocks: [
        ...KNOTS.map(key => ({type: 'markdown', approach: 'explanation', concepts: [key], body: {md: `The knot ${key}: ${'over and under, then pull it tight. '.repeat(5)}`}})),
        {type: 'question', approach: 'retrieval', concepts: ['k1'], body: {ref: 'q1'}},
      ],
      questions: [{ref: 'q1', ...knotQuestion('k1'), prompt: 'Name the knot k1 again.'}],
    }));
    const quiz = await ok('quiz', submitQuiz(lc, subject, run, {lesson: lesson.json.lesson.id, rationale: 'Six knots, new today.', items: KNOTS.map(key => ({role: 'new', question: knotQuestion(key)}))}));
    await ok('finish', lc.j(['finish', lesson.json.lesson.id]));
    // k6 missed and k5 guessed, so those two come back first.
    for (const [i, key] of KNOTS.entries()) {
      lc.advance({minutes: 1});
      await answerQ(lc, {question: (quiz.json.question_ids as string[])[i]!, quiz: quiz.json.quiz.id, seconds: 30, answer: key === 'k6' ? 'a bow' : key, confidence: key === 'k5' ? 'guess' : 'sure'});
    }
    await ok('run finish', lc.j(['run', 'finish', run, '--outcome', 'ok', '--summary', 'Taught.'], TUTOR));
    lc.advance({days: 4});
    return {subject, lesson: lesson.json.lesson.id, quiz: quiz.json.quiz.id};
  },

  /** The subject now, its lesson later: for one that arrives while the page is open. */
  async 'lesson-later'(lc) {
    later = await subjectAndRun(lc);
    return later;
  },
  async 'lesson-now'(lc) {
    const {subject, run} = later!;
    return (await ok('lesson', submitLesson(lc, subject, run, ownershipLesson()))).json.lesson.id;
  },

  /** A calculation asked line by line, as an inline check (#13). */
  async lines(lc) {
    const {subject, run} = await subjectAndRun(lc);
    const lesson = await ok('lesson', submitLesson(lc, subject, run, ownershipLesson({questions: [{...linesQuestion, ref: 'q1'}]})));
    return {subject, lesson: lesson.json.lesson.id};
  },

  /** Everything at once, and everything wide. */
  async everything(lc) {
    const {subject, run} = await subjectAndRun(lc);
    const base = ownershipLesson();
    const lesson = await ok('lesson', submitLesson(lc, subject, run, {...base, title: 'Every kind of block, including counterrevolutionarily-long-unbreakable-compound-words', sources: [...base.sources, {title: 'The Rust Book, ch. 4.2', url: 'https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html'}], blocks: await everyBlock(lc), questions: base.questions.map(q => ({...q, prompt: `${q.prompt}\n\n${FENCE}`}))}));
    const quiz = await ok('quiz', submitQuiz(lc, subject, run, {
      lesson: lesson.json.lesson.id,
      rationale: 'One of each.',
      items: everyQuestion.map(question => ({role: 'new', question})),
    }));
    await ok('proposal', lc.j(['proposal', 'add', '--file', lc.file('p.json', {
      title: 'A flashcard block for vocabulary drills',
      area: 'block_type',
      problem: 'Vocabulary taught as markdown tables is retained at 48% against 79% for everything else.',
      change: 'A flashcard block: prompt, recall before reveal, self-rating.',
      success: 'Retention of vocabulary concepts rises toward the overall rate.',
      evidence: [{kind: 'measure', note: 'retention 0.48 (n=40) vs 0.79'}],
    }), '--run', run], TUTOR));
    return {subject, lesson: lesson.json.lesson.id, quiz: quiz.json.quiz.id};
  },
};
