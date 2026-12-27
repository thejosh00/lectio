/**
 * Typed answers: numbers, short text, and fill-in-the-blanks. Each can be disputed ("I
 * was right"), because a key written in advance can't foresee every right phrasing.
 */
import {normalizeAnswer, parseNumber, patternProblem, textMatches} from '../core/normalize.ts';
import {Node, SLUG, result} from '../core/validate.ts';
import {graded, PART_ID, PART_ID_MESSAGE, type Anticipated, type QuestionType} from './types.ts';

export interface NumericBody {
  answer: number;
  tolerance: number;
  relative: boolean;
  unit: string | null;
  /** Wrong answers the tutor saw coming, each tagged like a wrong choice. Absent when none. */
  wrong?: NumericWrong[];
}

/** An anticipated wrong answer: within its tolerance (read like the key's), it records the tag. */
export interface NumericWrong extends Anticipated {
  answer: number;
  tolerance: number;
}

export interface Accepting {
  accept: string[];
  regex: string[];
  case_sensitive: boolean;
}

export type ShortTextBody = Accepting;

export interface ClozeBlank extends Accepting {
  /** Wrong answers the tutor saw coming for this blank (#13). Absent when none. */
  wrong?: BlankWrong[];
}

/** An anticipated wrong answer for a blank: one answer, or a pattern, compared the way the blank's key is. */
export interface BlankWrong extends Anticipated {
  answer: string | null;
  regex: string | null;
}

export interface ClozeBody {
  text: string;
  blanks: Record<string, ClozeBlank>;
}

/** A whole-answer pattern that compiles. */
function readPattern(node: Node): string | undefined {
  const pattern = node.string({max: 200});
  if (pattern === undefined) return undefined;
  const problem = patternProblem(pattern);
  if (problem === undefined) return pattern;
  node.fail(`is not a valid pattern: ${problem}`);
  return undefined;
}

function readAccepting(node: Node, allowed: readonly string[]): Accepting | undefined {
  const o = node.object(allowed);
  const accept = node.get('accept').stringArray({min: 1, max: 30, item: {max: 200}});
  const patterns = node.get('regex').optionalArray({max: 10});
  const regex: string[] = [];
  for (const p of patterns) {
    const pattern = readPattern(p);
    if (pattern !== undefined) regex.push(pattern);
  }
  const caseSensitive = node.get('case_sensitive').optionalBoolean() ?? false;
  if (accept !== undefined) {
    for (const [i, a] of accept.entries()) if (normalizeAnswer(a, caseSensitive) === '') node.get('accept').get(String(i)).fail('is empty once normalised');
  }
  return o && accept ? {accept, regex, case_sensitive: caseSensitive} : undefined;
}

const RELATIVE_MESSAGE = 'a relative tolerance is a fraction: 0.05 means within 5%';

/** Whether `value` is within `tolerance` of `target`: a fraction of it when `relative`. */
function withinTolerance(value: number, target: number, tolerance: number, relative: boolean): boolean {
  const allowed = relative ? tolerance * Math.abs(target) : tolerance;
  // A hair of slack, so 0.1 + 0.2 within 0 of 0.3 is right.
  return Math.abs(value - target) <= allowed + 1e-9 * Math.max(1, Math.abs(target));
}

/** The tag and the why of an anticipated wrong answer; `given` is the item's object, when it is one. */
function readAnticipated(item: Node, given: Record<string, unknown> | undefined): Anticipated {
  const misconception = item.get('misconception').optionalString({max: 48, pattern: SLUG, patternMessage: 'must be a lowercase slug like wrap-at-255'});
  const why = item.get('why').optionalString({max: 1000})?.trim() || undefined;
  if (given !== undefined && given['misconception'] === undefined && why === undefined) item.fail('says nothing: give it a misconception, a why, or both');
  return {misconception: misconception ?? null, why: why ?? null};
}

/** A blank's `wrong`: each an answer or a pattern, not one the key accepts, and saying something. */
function readBlankWrong(node: Node, key: Accepting | undefined): BlankWrong[] {
  const out: BlankWrong[] = [];
  const caseSensitive = key?.case_sensitive ?? false;
  for (const item of node.optionalArray({max: 10})) {
    const o = item.object(['answer', 'regex', 'misconception', 'why']);
    const says = readAnticipated(item, o);
    if (o === undefined) continue;
    if ((o['answer'] === undefined) === (o['regex'] === undefined)) {
      item.fail('needs an answer or a regex, one of them');
      continue;
    }
    if (o['regex'] !== undefined) {
      const regex = readPattern(item.get('regex'));
      if (regex !== undefined) out.push({answer: null, regex, ...says});
      continue;
    }
    const answer = item.get('answer').string({max: 200});
    if (answer === undefined) continue;
    const normal = normalizeAnswer(answer, caseSensitive);
    if (normal === '') item.get('answer').fail('is empty once normalised');
    else if (key !== undefined && textMatches(answer, key.accept, key.regex, caseSensitive)) item.get('answer').fail('is graded right: an anticipated wrong answer must be one the blank does not accept');
    else if (out.some(w => w.answer !== null && normalizeAnswer(w.answer, caseSensitive) === normal)) item.get('answer').fail(`"${answer}" is listed twice`);
    out.push({answer, regex: null, ...says});
  }
  return out;
}

/** `wrong`: anticipated wrong answers, each outside the key and saying something. */
function readWrong(node: Node, relative: boolean, key: {answer: number; tolerance: number; relative: boolean} | undefined): NumericWrong[] {
  const out: NumericWrong[] = [];
  for (const item of node.optionalArray({max: 10})) {
    const o = item.object(['answer', 'tolerance', 'misconception', 'why']);
    const answer = item.get('answer').number();
    const tolerance = item.get('tolerance').optionalNumber({min: 0}) ?? 0;
    if (relative && tolerance >= 1) item.get('tolerance').fail(RELATIVE_MESSAGE);
    const says = readAnticipated(item, o);
    if (answer === undefined) continue;
    if (key !== undefined && withinTolerance(answer, key.answer, key.tolerance, key.relative)) item.get('answer').fail('is graded right: an anticipated wrong answer must be outside the answer\'s tolerance');
    if (out.some(w => w.answer === answer)) item.get('answer').fail(`${answer} is listed twice`);
    out.push({answer, tolerance, ...says});
  }
  return out;
}

const readText = (answer: unknown, _body: unknown, path: string) => {
  const node = Node.root(answer, path);
  if (typeof node.value === 'number') return result(node.issues, String(node.value));
  return result(node.issues, node.string({min: 0, max: 2000}));
};

export const numeric: QuestionType<NumericBody, number> = {
  type: 'numeric',
  milestone: 'M2',
  gradedBy: 'app',
  disputable: true,
  shape: '{answer: <number>, tolerance: <number ≥ 0>, relative?: false, unit?: "ms", wrong?: [{answer, tolerance?: 0, misconception?, why?}]}',
  answerShape: '<number> (or a string like "1,024" or "12 ms")',
  validate(body, path) {
    const node = Node.root(body, path);
    const o = node.object(['answer', 'tolerance', 'relative', 'unit', 'wrong']);
    const answer = node.get('answer').number();
    const tolerance = node.get('tolerance').number({min: 0});
    const relative = node.get('relative').optionalBoolean() ?? false;
    const unit = node.get('unit').optionalString({max: 24});
    if (relative && tolerance !== undefined && tolerance >= 1) node.get('tolerance').fail(RELATIVE_MESSAGE);
    const key = answer !== undefined && tolerance !== undefined ? {answer, tolerance, relative} : undefined;
    const wrong = readWrong(node.get('wrong'), relative, key);
    return result(node.issues, o && key !== undefined ? {...key, unit: unit?.trim() || null, ...(wrong.length === 0 ? {} : {wrong})} : undefined);
  },
  learnerBody: body => ({unit: body.unit}),
  reveal: body => ({answer: body.answer, tolerance: body.tolerance, relative: body.relative, unit: body.unit}),
  orderIds: () => null,
  readAnswer(answer, body, path) {
    const node = Node.root(answer, path);
    if (typeof answer === 'number' && Number.isFinite(answer)) return result(node.issues, answer);
    if (typeof answer === 'string') {
      const n = parseNumber(answer, body.unit);
      if (n !== undefined) return result(node.issues, n);
      return result<number>([{path, message: `"${answer}" is not a number`}], undefined);
    }
    return result<number>([{path, message: 'must be a number'}], undefined);
  },
  grade(body, answer) {
    if (withinTolerance(answer, body.answer, body.tolerance, body.relative)) return graded(1);
    const anticipated = body.wrong?.find(w => withinTolerance(answer, w.answer, w.tolerance, body.relative));
    return graded(0, {misconception: anticipated?.misconception ?? null, why: anticipated?.why ?? null});
  },
  plainText: body => (body.unit === null ? '  (a number)' : `  (a number, in ${body.unit})`),
  answerText: body => {
    const within = body.tolerance === 0 ? '' : body.relative ? ` (±${body.tolerance * 100}%)` : ` (±${body.tolerance})`;
    return `${body.answer}${body.unit === null ? '' : ` ${body.unit}`}${within}`;
  },
};

export const shortText: QuestionType<ShortTextBody, string> = {
  type: 'short_text',
  milestone: 'M2',
  gradedBy: 'app',
  disputable: true,
  shape: '{accept: ["answers"], regex?: ["whole-answer patterns"], case_sensitive?: false}',
  answerShape: '"<text>"',
  validate(body, path) {
    const node = Node.root(body, path);
    return result(node.issues, readAccepting(node, ['accept', 'regex', 'case_sensitive']));
  },
  learnerBody: () => ({}),
  reveal: body => ({accept: body.accept}),
  orderIds: () => null,
  readAnswer: readText,
  grade: (body, answer) => graded(textMatches(answer, body.accept, body.regex, body.case_sensitive) ? 1 : 0),
  plainText: () => '  (type your answer)',
  answerText: body => body.accept.join(' / '),
};

const BLANK = /\{\{([A-Za-z0-9_-]{1,24})\}\}/g;

export const blanksIn = (text: string) => [...text.matchAll(BLANK)].map(m => m[1]!);

export const cloze: QuestionType<ClozeBody, Record<string, string>> = {
  type: 'cloze',
  milestone: 'M2',
  gradedBy: 'app',
  disputable: true,
  shape: '{text: "The {{1}} owns it until it is {{2}}.", blanks: {"1": {accept, regex?, case_sensitive?, wrong?: [{answer | regex, misconception?, why?}]}, "2": {…}}}',
  answerShape: '{"1": "<text>", "2": "<text>"}',
  validate(body, path) {
    const node = Node.root(body, path);
    const o = node.object(['text', 'blanks']);
    const text = node.get('text').string({max: 4000});
    const blanksNode = node.get('blanks');
    const blanksObject = blanksNode.object();
    const named = text === undefined ? [] : blanksIn(text);
    if (text !== undefined && named.length === 0) node.get('text').fail('has no blanks: mark each with {{1}}, {{2}}…');
    if (new Set(named).size !== named.length) node.get('text').fail('uses a blank twice');
    const blanks: Record<string, ClozeBlank> = {};
    for (const key of Object.keys(blanksObject ?? {})) {
      if (!PART_ID.test(key)) blanksNode.get(key).fail(PART_ID_MESSAGE);
      if (!named.includes(key)) blanksNode.get(key).fail(`is not a blank in the text ({{${key}}})`);
      const accepting = readAccepting(blanksNode.get(key), ['accept', 'regex', 'case_sensitive', 'wrong']);
      const wrong = readBlankWrong(blanksNode.get(key).get('wrong'), accepting);
      if (accepting !== undefined) blanks[key] = wrong.length === 0 ? accepting : {...accepting, wrong};
    }
    for (const key of named) if (blanksObject !== undefined && !Object.hasOwn(blanksObject, key)) blanksNode.fail(`has nothing for {{${key}}}`);
    return result(node.issues, o && text !== undefined && blanksObject !== undefined ? {text, blanks} : undefined);
  },
  learnerBody: body => ({text: body.text, blanks: blanksIn(body.text)}),
  reveal: body => ({blanks: Object.fromEntries(Object.entries(body.blanks).map(([k, b]) => [k, b.accept]))}),
  orderIds: () => null,
  readAnswer(answer, body, path) {
    const node = Node.root(answer, path);
    const o = node.object(blanksIn(body.text));
    const out: Record<string, string> = {};
    for (const key of blanksIn(body.text)) {
      const value = node.get(key).value;
      out[key] = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
      if (value !== undefined && value !== null && typeof value !== 'string' && typeof value !== 'number') node.get(key).fail('must be a string');
    }
    return result(node.issues, o === undefined ? undefined : out);
  },
  grade(body, answer) {
    const keys = blanksIn(body.text);
    const detail = Object.fromEntries(keys.map(k => [k, textMatches(answer[k] ?? '', body.blanks[k]!.accept, body.blanks[k]!.regex, body.blanks[k]!.case_sensitive)]));
    // Each wrong blank against the answers foreseen for it, first match first. The score is the same either way.
    const parts: Record<string, Anticipated> = {};
    for (const k of keys.filter(key => !detail[key])) {
      const blank = body.blanks[k]!;
      const match = blank.wrong?.find(w => textMatches(answer[k] ?? '', w.answer === null ? [] : [w.answer], w.regex === null ? [] : [w.regex], blank.case_sensitive));
      if (match !== undefined) parts[k] = {misconception: match.misconception, why: match.why};
    }
    const matched = Object.values(parts);
    return graded(keys.filter(k => detail[k]).length / keys.length, {
      detail,
      misconception: matched.find(m => m.misconception !== null)?.misconception ?? null,
      parts: matched.length === 0 ? null : parts,
    });
  },
  plainText: body => `  ${body.text.replace(BLANK, (_, k: string) => `[${k}: ____]`)}`,
  answerText: body => body.text.replace(BLANK, (_, k: string) => `[${body.blanks[k]?.accept[0] ?? '?'}]`),
};
