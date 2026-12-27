/**
 * How typed answers are compared: NFKC, trimmed, whitespace collapsed, surrounding
 * punctuation stripped, and lowercased unless the question is case-sensitive. So
 * "  The Owner. " and "the owner" are the same answer, and "C++" keeps its pluses
 * (they are symbols, not punctuation).
 *
 * A minus sign on a number is not punctuation (#15): "-256", "−256" and "- 256" are one
 * answer, written "-256", and "256" is another.
 */

const SURROUNDING_PUNCTUATION = /^[\p{P}\s]+|[\p{P}\s]+$/gu;

/**
 * A minus sign before a number, past any opening quote or bracket: a hyphen, the minus
 * character, or the short dashes a keyboard or a paste puts in their place. A currency
 * sign may stand between ("-$5").
 */
const LEADING_MINUS = /^[\p{P}\s]*[-\u2010\u2012\u2013\u2212]\s*(?=\p{Sc}?\s*\.?\d)/u;
const TRAILING_PUNCTUATION = /[\p{P}\s]+$/u;

export function normalizeAnswer(text: string, caseSensitive = false): string {
  const spaced = text.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const minus = LEADING_MINUS.exec(spaced);
  const folded = minus === null ? spaced.replace(SURROUNDING_PUNCTUATION, '') : `-${spaced.slice(minus[0].length).replace(TRAILING_PUNCTUATION, '')}`;
  return caseSensitive ? folded : folded.toLowerCase();
}

/** Whether a typed answer matches any accepted answer or any whole-answer pattern. */
export function textMatches(answer: string, accept: readonly string[], patterns: readonly string[], caseSensitive = false): boolean {
  const given = normalizeAnswer(answer, caseSensitive);
  if (given === '') return false;
  if (accept.some(a => normalizeAnswer(a, caseSensitive) === given)) return true;
  // A pattern may have been written with either minus character.
  const forms = given.startsWith('-') ? [given, `\u2212${given.slice(1)}`] : [given];
  return patterns.some(p => forms.some(form => new RegExp(`^(?:${p})$`, caseSensitive ? 'u' : 'iu').test(form)));
}

/** A pattern the tutor wrote, checked before it is stored. Undefined if it compiles. */
export function patternProblem(pattern: string): string | undefined {
  try {
    new RegExp(`^(?:${pattern})$`, 'u');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * A number as someone might type it: "3.5", "-2", "1,000", "1e3", "12 ms". The unit, if
 * the question has one, may follow. Undefined if it isn't a number.
 */
export function parseNumber(text: string, unit?: string | null): number | undefined {
  let t = text.normalize('NFKC').trim();
  if (unit !== undefined && unit !== null && unit !== '' && t.toLowerCase().endsWith(unit.toLowerCase())) t = t.slice(0, -unit.length).trim();
  t = t.replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\s+/g, '').replace(/^\+/, '').replace(/−/g, '-');
  if (!/^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}
