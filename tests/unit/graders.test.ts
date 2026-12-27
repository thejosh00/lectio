/**
 * Every grader's edges. Grading is pure and on the server, so the CLI and the web grade
 * identically; these are the cases that decide whether the learner is told the truth.
 */
import {describe, expect, test} from 'bun:test';
import {normalizeAnswer, parseNumber, textMatches} from '../../src/core/normalize.ts';
import {questionType} from '../../src/questions/index.ts';
import type {GradeResult} from '../../src/questions/types.ts';

function check(type: string, body: unknown, answer: unknown): Partial<GradeResult> & {error?: unknown} {
  const t = questionType(type)!;
  const valid = t.validate(body, 'body');
  if (!valid.ok) throw new Error(JSON.stringify(valid.issues));
  const read = t.readAnswer(answer, valid.value, 'answer');
  if (!read.ok) return {error: read.issues};
  return t.grade(valid.value, read.value);
}

const issues = (type: string, body: unknown) => {
  const result = questionType(type)!.validate(body, 'body');
  return result.ok ? [] : result.issues.map(i => `${i.path}: ${i.message}`);
};

describe('normalisation', () => {
  test('NFKC, trim, collapse whitespace, strip surrounding punctuation, lowercase', () => {
    expect(normalizeAnswer('  The   Owner. ')).toBe('the owner');
    expect(normalizeAnswer('“moved”')).toBe('moved');
    expect(normalizeAnswer('ＡＢＣ')).toBe('abc');
    expect(normalizeAnswer('C++')).toBe('c++');
    expect(normalizeAnswer('e.g.')).toBe('e.g');
    expect(normalizeAnswer('Rust', true)).toBe('Rust');
    expect(normalizeAnswer('...')).toBe('');
  });

  test('a minus sign on a number is kept, in one spelling (#15)', () => {
    for (const typed of ['-256', '−256', '- 256', '− 256', '\u2013256', '\u2010256', ' “-256.” ', '(-256)', '－２５６']) expect(normalizeAnswer(typed)).toBe('-256');
    expect(normalizeAnswer('-.5')).toBe('-.5');
    expect(normalizeAnswer('-12 PX')).toBe('-12 px');
    expect(normalizeAnswer('−20%')).toBe('-20');
    expect(normalizeAnswer('-$5')).toBe('-$5');
    expect(normalizeAnswer('(-3, 4)')).toBe('-3, 4');
    // Without one, a number is what it was, and so is a dash that isn't on a number.
    expect(normalizeAnswer('(256)')).toBe('256');
    expect(normalizeAnswer('+256')).toBe('+256');
    expect(normalizeAnswer('256-')).toBe('256');
    expect(normalizeAnswer('- the owner')).toBe('the owner');
    expect(normalizeAnswer('--verbose')).toBe('verbose');
    expect(normalizeAnswer('-x2')).toBe('x2');
  });

  test('a signed number matches only its own sign, in answers and patterns (#15)', () => {
    for (const key of ['-256', '−256', '- 256']) {
      expect(textMatches('-256', [key], [])).toBe(true);
      expect(textMatches('−256', [key], [])).toBe(true);
      expect(textMatches('256', [key], [])).toBe(false);
    }
    expect(textMatches('-256', ['256'], [])).toBe(false);
    // Whichever minus the pattern was written with, and whichever was typed.
    for (const pattern of ['-256(\\.0+)?', '−256(\\.0+)?', '^[-−]\\s?256(\\.0+)?$']) {
      expect(textMatches('-256.0', [], [pattern])).toBe(true);
      expect(textMatches('− 256.0', [], [pattern])).toBe(true);
      expect(textMatches('256.0', [], [pattern])).toBe(false);
    }
    expect(textMatches('-256', [], ['256'])).toBe(false);
  });

  test('accepted answers are normalised too; patterns match the whole answer', () => {
    expect(textMatches('the OWNER', ['The owner.'], [])).toBe(true);
    expect(textMatches('', [''], [])).toBe(false);
    expect(textMatches('dropped', [], ['drop(ped)?'])).toBe(true);
    expect(textMatches('not dropped', [], ['drop(ped)?'])).toBe(false);
    expect(textMatches('Rust', ['rust'], [], true)).toBe(false);
  });

  test('numbers as people type them', () => {
    expect(parseNumber('3.5')).toBe(3.5);
    expect(parseNumber('1,000')).toBe(1000);
    expect(parseNumber('−2')).toBe(-2);
    expect(parseNumber('12 ms', 'ms')).toBe(12);
    expect(parseNumber('1e3')).toBe(1000);
    expect(parseNumber('.5')).toBe(0.5);
    expect(parseNumber('twelve')).toBeUndefined();
    expect(parseNumber('1,00')).toBeUndefined();
  });
});

describe('multiple choice', () => {
  const body = {
    choices: [
      {id: 'a', md: 'shallow', misconception: 'move-is-shallow-copy', why: 'two owners'},
      {id: 'b', md: 'moved'},
      {id: 'c', md: 'deep'},
    ],
    answer: 'b',
  };
  test('right, wrong with its tag and why, wrong without', () => {
    expect(check('multiple_choice', body, 'b')).toMatchObject({score: 1, misconception: null});
    expect(check('multiple_choice', body, 'a')).toMatchObject({score: 0, misconception: 'move-is-shallow-copy', why: 'two owners'});
    expect(check('multiple_choice', body, 'c')).toMatchObject({score: 0, misconception: null, why: null});
  });
  test('answers are choice ids, not positions', () => {
    expect(check('multiple_choice', body, '2')).toHaveProperty('error');
  });
  test('the key must be a choice; a right answer has no misconception; ids are unique', () => {
    expect(issues('multiple_choice', {...body, answer: 'z'})).toEqual(['body.answer: "z" is not one of the choice ids']);
    expect(issues('multiple_choice', {choices: [{id: 'a', md: 'x', misconception: 'oops'}, {id: 'a', md: 'y'}], answer: 'a'})).toEqual([
      'body.choices[0].misconception: is for wrong choices; this one is an answer',
      'body.choices[1].id: "a" is used by more than one choice',
    ]);
  });
  test('the learner view carries no key, tags or whys; the reveal does', () => {
    const t = questionType('multiple_choice')!;
    const parsed = t.validate(body, 'body');
    if (!parsed.ok) throw new Error();
    expect(JSON.stringify(t.learnerBody(parsed.value))).not.toMatch(/answer|misconception|why/);
    expect(t.orderIds(parsed.value)).toEqual(['a', 'b', 'c']);
    expect(t.orderIds({...parsed.value, shuffle: false})).toBeNull();
  });
});

describe('multi-select', () => {
  const body = {choices: [{id: 'a', md: '1'}, {id: 'b', md: '2'}, {id: 'c', md: '3', misconception: 'x-tag'}, {id: 'd', md: '4'}], answer: ['a', 'b']};
  test('(right picks − wrong picks) / right answers, floor 0', () => {
    expect(check('multi_select', body, ['a', 'b'])).toMatchObject({score: 1});
    expect(check('multi_select', body, ['a'])).toMatchObject({score: 0.5});
    expect(check('multi_select', body, ['a', 'b', 'c'])).toMatchObject({score: 0.5, misconception: 'x-tag'});
    expect(check('multi_select', body, ['a', 'c', 'd'])).toMatchObject({score: 0});
    expect(check('multi_select', body, [])).toMatchObject({score: 0});
  });
  test('a pick twice or an unknown id is refused', () => {
    expect(check('multi_select', body, ['a', 'a'])).toHaveProperty('error');
    expect(check('multi_select', body, ['z'])).toHaveProperty('error');
  });
});

describe('numeric', () => {
  test('absolute tolerance, inclusive', () => {
    const body = {answer: 10, tolerance: 0.5};
    expect(check('numeric', body, 10.5)).toMatchObject({score: 1});
    expect(check('numeric', body, 10.51)).toMatchObject({score: 0});
    expect(check('numeric', body, '9.5')).toMatchObject({score: 1});
  });
  test('relative tolerance, and floating point slack', () => {
    expect(check('numeric', {answer: 200, tolerance: 0.05, relative: true}, 210)).toMatchObject({score: 1});
    expect(check('numeric', {answer: 200, tolerance: 0.05, relative: true}, 211)).toMatchObject({score: 0});
    expect(check('numeric', {answer: 0.3, tolerance: 0}, 0.1 + 0.2)).toMatchObject({score: 1});
    expect(check('numeric', {answer: -4, tolerance: 0}, '−4')).toMatchObject({score: 1});
  });
  test('units may be typed; words are not numbers', () => {
    expect(check('numeric', {answer: 12, tolerance: 0, unit: 'ms'}, '12 ms')).toMatchObject({score: 1});
    expect(check('numeric', {answer: 12, tolerance: 0}, 'twelve')).toHaveProperty('error');
  });
  test('a relative tolerance is a fraction', () => {
    expect(issues('numeric', {answer: 1, tolerance: 5, relative: true})).toHaveLength(1);
  });

  const wrap = {
    answer: 44,
    tolerance: 0,
    wrong: [
      {answer: 45, misconception: 'wrap-at-255', why: 'A uint8 wraps at 256: 300 − 256 is 44.'},
      {answer: 300, tolerance: 0, misconception: 'uint8-never-wraps'},
      {answer: -1, tolerance: 2, why: 'Unsigned values are never negative.'},
    ],
  };
  test('an anticipated wrong answer records its tag and its why, like a tagged choice', () => {
    expect(check('numeric', wrap, 45)).toMatchObject({score: 0, misconception: 'wrap-at-255', why: 'A uint8 wraps at 256: 300 − 256 is 44.'});
    expect(check('numeric', wrap, '300')).toMatchObject({score: 0, misconception: 'uint8-never-wraps', why: null});
    expect(check('numeric', wrap, -2.5)).toMatchObject({score: 0, misconception: null, why: 'Unsigned values are never negative.'});
    expect(check('numeric', wrap, 46)).toMatchObject({score: 0, misconception: null, why: null});
    expect(check('numeric', wrap, 44)).toMatchObject({score: 1, misconception: null, why: null});
  });
  test("a wrong answer's tolerance is read like the key's: a fraction when relative", () => {
    const body = {answer: 1000, tolerance: 0.01, relative: true, wrong: [{answer: 1024, tolerance: 0.01, misconception: 'kib-as-kb'}]};
    expect(check('numeric', body, 1034)).toMatchObject({score: 0, misconception: 'kib-as-kb'});
    expect(check('numeric', body, 1035)).toMatchObject({score: 0, misconception: null});
    expect(issues('numeric', {...body, wrong: [{answer: 1024, tolerance: 2, misconception: 'kib-as-kb'}]})).toEqual(['body.wrong[0].tolerance: a relative tolerance is a fraction: 0.05 means within 5%']);
  });
  test('each wrong answer says something, is outside the key, and is listed once', () => {
    expect(issues('numeric', {answer: 44, tolerance: 1, wrong: [{answer: 45, misconception: 'wrap-at-255'}]})).toEqual(["body.wrong[0].answer: is graded right: an anticipated wrong answer must be outside the answer's tolerance"]);
    expect(issues('numeric', {answer: 44, tolerance: 0, wrong: [{answer: 45}, {answer: 46, why: '  '}]})).toEqual([
      'body.wrong[0]: says nothing: give it a misconception, a why, or both',
      'body.wrong[1]: says nothing: give it a misconception, a why, or both',
    ]);
    expect(issues('numeric', {answer: 44, tolerance: 0, wrong: [{answer: 45, why: 'a'}, {answer: 45, why: 'b'}]})).toEqual(['body.wrong[1].answer: 45 is listed twice']);
    expect(issues('numeric', {answer: 44, tolerance: 0, wrong: [{answer: 45, misconception: 'Wrap At 255', choice: 'a'}]})).toEqual([
      'body.wrong[0].choice: is not a field here; expected answer, tolerance, misconception, why',
      'body.wrong[0].misconception: must be a lowercase slug like wrap-at-255',
    ]);
    expect(issues('numeric', {answer: 44, tolerance: 0, wrong: {answer: 45}})).toEqual(['body.wrong: must be a list']);
  });
  test('the learner never sees the wrong answers, and a body without them keeps its shape', () => {
    const t = questionType('numeric')!;
    const parsed = t.validate(wrap, 'body');
    if (!parsed.ok) throw new Error('invalid');
    expect(JSON.stringify(t.learnerBody(parsed.value))).not.toMatch(/wrong|misconception|why|45/);
    const plain = t.validate({answer: 4, tolerance: 0}, 'body');
    expect(plain.ok && plain.value).toEqual({answer: 4, tolerance: 0, relative: false, unit: null});
    const empty = t.validate({answer: 4, tolerance: 0, wrong: []}, 'body');
    expect(empty.ok && empty.value).toEqual({answer: 4, tolerance: 0, relative: false, unit: null});
  });
});

describe('short text', () => {
  test('accepted answers and patterns, case-insensitive by default', () => {
    const body = {accept: ['the owner', 'owner'], regex: ['(its )?owning (variable|binding)']};
    expect(check('short_text', body, 'The Owner!')).toMatchObject({score: 1});
    expect(check('short_text', body, 'its owning binding')).toMatchObject({score: 1});
    expect(check('short_text', body, 'the borrower')).toMatchObject({score: 0});
    expect(check('short_text', body, '')).toMatchObject({score: 0});
  });
  test('case-sensitive when asked', () => {
    expect(check('short_text', {accept: ['Vec'], case_sensitive: true}, 'vec')).toMatchObject({score: 0});
    expect(check('short_text', {accept: ['Vec'], case_sensitive: true}, 'Vec')).toMatchObject({score: 1});
  });
  test('a pattern that does not compile is refused at submission', () => {
    expect(issues('short_text', {accept: ['x'], regex: ['(unclosed']})[0]).toContain('body.regex[0]: is not a valid pattern');
  });
  test('it can be disputed', () => {
    expect(questionType('short_text')!.disputable).toBe(true);
    expect(questionType('multiple_choice')!.disputable).toBe(false);
  });
});

describe('cloze', () => {
  const lines = {
    text: 'x = {{x}}, y = {{y}}, sum = {{s}}',
    blanks: {
      x: {accept: ['200'], wrong: [{answer: '80', misconception: 'xy-for-row-col', why: 'x is the column.'}]},
      y: {accept: ['80'], wrong: [{answer: '200', misconception: 'xy-for-row-col'}, {regex: '\\d{4}', why: 'Far too big.'}]},
      s: {accept: ['280']},
    },
  };
  test('a wrong blank that matches an anticipated answer says which idea it showed, and the score stays the share right (#13)', () => {
    expect(check('cloze', lines, {x: ' 80. ', y: '200', s: '280'})).toMatchObject({
      score: 1 / 3,
      misconception: 'xy-for-row-col',
      why: null,
      detail: {x: false, y: false, s: true},
      parts: {x: {misconception: 'xy-for-row-col', why: 'x is the column.'}, y: {misconception: 'xy-for-row-col', why: null}},
    });
    // A pattern matches the whole answer; one with only a why records no tag.
    expect(check('cloze', lines, {x: '200', y: '2000', s: '280'})).toMatchObject({misconception: null, parts: {y: {misconception: null, why: 'Far too big.'}}});
    // Unforeseen, empty, right, or right in another blank: nothing.
    expect(check('cloze', lines, {x: '7', y: '', s: '80'})).toMatchObject({score: 0, misconception: null, parts: null});
    expect(check('cloze', lines, {x: '200', y: '80', s: '280'})).toMatchObject({score: 1, misconception: null, parts: null});
  });
  test('a dropped minus sign is wrong, and can be anticipated (#15)', () => {
    const signed = {text: 'R = {{r}}', blanks: {r: {accept: ['-256'], wrong: [{answer: '256', misconception: 'dropped-sign', why: 'Below zero.'}, {regex: '-0?\\.256', why: 'A thousand times too small.'}]}}};
    expect(issues('cloze', signed)).toEqual([]);
    for (const typed of ['-256', '−256', '- 256']) expect(check('cloze', signed, {r: typed})).toMatchObject({score: 1, parts: null});
    expect(check('cloze', signed, {r: '256'})).toMatchObject({score: 0, misconception: 'dropped-sign', parts: {r: {why: 'Below zero.'}}});
    expect(check('cloze', signed, {r: '−0.256'})).toMatchObject({score: 0, parts: {r: {why: 'A thousand times too small.'}}});
    // Either minus is the same answer, so one the key accepts is still refused.
    expect(issues('cloze', {text: '{{r}}', blanks: {r: {accept: ['-256'], wrong: [{answer: '−256', why: 'a'}]}}})[0]).toContain('is graded right');
    expect(check('short_text', {accept: ['-3']}, '3')).toMatchObject({score: 0});
    expect(check('short_text', {accept: ['-3']}, -3)).toMatchObject({score: 1});
  });
  test('each anticipated answer is one the blank refuses, says something, and is an answer or a pattern', () => {
    const wrong = (list: unknown, blank: Record<string, unknown> = {accept: ['Owner'], regex: ['own.*']}) => issues('cloze', {text: 'The {{1}}.', blanks: {'1': {...blank, wrong: list}}});
    const at = 'body.blanks["1"].wrong';
    expect(wrong([{answer: ' owner.', why: 'a'}])).toEqual([`${at}[0].answer: is graded right: an anticipated wrong answer must be one the blank does not accept`]);
    expect(wrong([{answer: 'owning', why: 'a'}])).toEqual([`${at}[0].answer: is graded right: an anticipated wrong answer must be one the blank does not accept`]);
    expect(wrong([{answer: 'owner', why: 'case matters here'}], {accept: ['Owner'], case_sensitive: true})).toEqual([]);
    expect(wrong([{answer: 'heap'}])).toEqual([`${at}[0]: says nothing: give it a misconception, a why, or both`]);
    expect(wrong([{answer: 'heap', why: 'a'}, {answer: 'Heap', why: 'b'}])).toEqual([`${at}[1].answer: "Heap" is listed twice`]);
    expect(wrong([{why: 'a'}, {answer: 'heap', regex: 'h.*', why: 'a'}])).toEqual([`${at}[0]: needs an answer or a regex, one of them`, `${at}[1]: needs an answer or a regex, one of them`]);
    expect(wrong([{regex: '(', why: 'a'}])[0]).toStartWith(`${at}[0].regex: is not a valid pattern`);
    expect(wrong([{answer: '.', why: 'a'}])).toEqual([`${at}[0].answer: is empty once normalised`]);
    expect(wrong([{answer: 'heap', misconception: 'On Heap', tag: 'x'}])).toEqual([
      `${at}[0].tag: is not a field here; expected answer, regex, misconception, why`,
      `${at}[0].misconception: must be a lowercase slug like wrap-at-255`,
    ]);
  });
  test('the learner sees none of it before or in the key, and a blank without it keeps its shape', () => {
    const t = questionType('cloze')!;
    const parsed = t.validate(lines, 'body');
    if (!parsed.ok) throw new Error('should be valid');
    expect(JSON.stringify([t.learnerBody(parsed.value), t.reveal(parsed.value), t.plainText(parsed.value), t.answerText(parsed.value)])).not.toMatch(/wrong|misconception|xy-for|column|big/);
    const empty = t.validate({text: '{{1}}', blanks: {'1': {accept: ['a'], wrong: []}}}, 'body');
    expect(empty.ok && empty.value).toEqual({text: '{{1}}', blanks: {'1': {accept: ['a'], regex: [], case_sensitive: false}}});
  });
  const body = {text: 'The {{1}} owns it until it is {{2}}.', blanks: {'1': {accept: ['owner']}, '2': {accept: ['dropped'], regex: ['freed']}}};
  test('the share of blanks right, with per-blank detail', () => {
    expect(check('cloze', body, {'1': 'Owner', '2': 'freed'})).toMatchObject({score: 1, detail: {'1': true, '2': true}});
    expect(check('cloze', body, {'1': 'owner', '2': 'moved'})).toMatchObject({score: 0.5, detail: {'1': true, '2': false}});
    expect(check('cloze', body, {'1': 'owner'})).toMatchObject({score: 0.5});
  });
  test('blanks and the text must agree', () => {
    expect(issues('cloze', {text: 'The {{1}} owns it.', blanks: {'1': {accept: ['owner']}, '2': {accept: ['x']}}})).toEqual(['body.blanks["2"]: is not a blank in the text ({{2}})']);
    expect(issues('cloze', {text: 'The {{1}} owns {{2}}.', blanks: {'1': {accept: ['owner']}}})).toEqual(['body.blanks: has nothing for {{2}}']);
    expect(issues('cloze', {text: 'No blanks.', blanks: {}})).toEqual(['body.text: has no blanks: mark each with {{1}}, {{2}}…']);
  });
});

describe('ordering', () => {
  const body = {items: [{id: 'parse', md: 'parse'}, {id: 'check', md: 'type-check'}, {id: 'borrow', md: 'borrow-check'}, {id: 'gen', md: 'codegen'}], answer: ['parse', 'check', 'borrow', 'gen']};
  test('the share of pairs in the right relative order', () => {
    expect(check('ordering', body, ['parse', 'check', 'borrow', 'gen'])).toMatchObject({score: 1});
    // One adjacent swap breaks one pair of six.
    expect(check('ordering', body, ['check', 'parse', 'borrow', 'gen'])?.score).toBeCloseTo(5 / 6);
    expect(check('ordering', body, ['gen', 'borrow', 'check', 'parse'])).toMatchObject({score: 0});
  });
  test('an answer must use every item once', () => {
    expect(check('ordering', body, ['parse', 'check', 'borrow'])).toHaveProperty('error');
    expect(check('ordering', body, ['parse', 'parse', 'borrow', 'gen'])).toHaveProperty('error');
  });
  test('the shown order is a permutation of item ids, independent of the answer', () => {
    const t = questionType('ordering')!;
    const parsed = t.validate(body, 'body');
    if (!parsed.ok) throw new Error();
    expect(t.orderIds(parsed.value)).toEqual(['parse', 'check', 'borrow', 'gen']);
    expect(JSON.stringify(t.learnerBody(parsed.value))).not.toContain('answer');
  });
});

describe('matching', () => {
  const body = {
    left: [{id: 'own', md: 'ownership'}, {id: 'bor', md: 'borrowing'}, {id: 'life', md: 'lifetimes'}],
    right: [{id: 'r1', md: 'who frees it'}, {id: 'r2', md: 'using without owning'}, {id: 'r3', md: 'how long a reference is valid'}, {id: 'r4', md: 'a distractor'}],
    answer: {own: 'r1', bor: 'r2', life: 'r3'},
  };
  test('the share matched', () => {
    expect(check('matching', body, {own: 'r1', bor: 'r2', life: 'r3'})).toMatchObject({score: 1});
    expect(check('matching', body, {own: 'r1', bor: 'r3', life: 'r2'})?.score).toBeCloseTo(1 / 3);
    expect(check('matching', body, {own: 'r4'})?.score).toBe(0);
  });
  test('every left item needs a match in the key', () => {
    expect(issues('matching', {...body, answer: {own: 'r1'}})).toEqual(['body.answer: has no match for "bor"', 'body.answer: has no match for "life"']);
  });
});

describe('free response', () => {
  test('waits for a self-grade', () => {
    expect(check('free_response', {model_answer: 'Because…', rubric: ['names the owner']}, 'my answer')).toMatchObject({score: null});
    expect(questionType('free_response')!.gradedBy).toBe('self');
  });
});
