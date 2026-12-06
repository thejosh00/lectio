/**
 * A question is asked again weeks later, in a review, with no lesson around it. One that
 * points back ("the `/ping` endpoint above", "Same `img` and `k`", "the challenge script
 * from the lesson") reads fine in the lesson's own quiz and can't be answered in a review.
 * Warnings were not enough (the tutor wrote more after they shipped), so a new or fixed
 * question that points back is refused, and practice, which the app assembles, skips the
 * old ones until they are rewritten. What fixes one is putting the thing it points at into
 * the question: the code or table in its prompt, the picture as its `figure`.
 */

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // "the code above", "`dark` (above)", "as above"; not "climbs above its usual spot",
  // "films it from above" or "smooth above and below that".
  [/`\s*\(above\)|(?<!\bfrom\s)\babove\b(?![\s*_]*(?:(?:its|the|a|an|his|her|their|it)\b|\d))(?!\))(?!\s+(?:and|or)\s+below)/i, '"above"'],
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

/** Why a submitted prompt is refused, or undefined when it stands alone. */
export function standaloneProblem(prompt: string): string | undefined {
  const hits = leansOn(prompt);
  return hits.length === 0
    ? undefined
    : `leans on the lesson (${hits.join(', ')}); a review asks it alone, weeks later: put what it points at in the prompt or its figure`;
}
