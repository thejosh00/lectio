/**
 * A question is asked again weeks later, in a review, with no lesson around it. One that
 * points back ("the `/ping` endpoint above", "Same `img` and `k`", "the challenge script
 * from the lesson") reads fine in the lesson's own quiz and can't be answered in a review.
 * These are warnings, never refusals: the patterns are a sieve, and a few hits are fine
 * ("above the rubber"). What fixes one is putting the thing it points at into the question:
 * the code or table in its prompt, the picture as its `figure`.
 */

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // "the code above", "`dark` (above)", "as above"; not "climbs above its usual spot".
  [/`\s*\(above\)|\babove\b(?![\s*_]*(?:(?:its|the|a|an|his|her|their|it)\b|\d))(?!\))/i, '"above"'],
  [/^\W*same\b/i, 'starts "Same …"'],
  [/\b(?:from|in) the (?:lesson|reading|example)\b|\bthe lesson'?s\b/i, 'points at the lesson'],
  [/\b[Tt]he original\s+[`"]/, '"the original …"'],
  [/\bbefore reading on\b/i, '"before reading on"'],
];

/** What in a prompt leans on context it won't have in a review; empty when it stands alone. */
export function leansOn(prompt: string): string[] {
  // Code in the prompt is the context; only the words around it can point elsewhere.
  const words = prompt.replace(/```[\s\S]*?```/g, ' ');
  return PATTERNS.filter(([re]) => re.test(words)).map(([, what]) => what);
}

/** The warnings for one question's prompt; `path` is where it sits (`questions[2]`). */
export function standaloneWarnings(question: {prompt: string}, path: string): string[] {
  const hits = leansOn(question.prompt);
  return hits.length === 0
    ? []
    : [`${path}.prompt: leans on the lesson (${hits.join(', ')}); a review asks it alone, so put what it points at in the prompt or its figure`];
}
