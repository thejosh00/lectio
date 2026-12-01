/** A question is asked alone in a review: prompts that point back at their lesson get a warning. */
import {describe, expect, test} from 'bun:test';
import {leansOn, standaloneWarnings} from '../../src/core/standaloneLint.ts';

describe('questions that lean on their lesson', () => {
  test('pointing back is caught', () => {
    for (const prompt of [
      'On the `/ping` endpoint above, a request sets `host = "8.8.8.8; cat /etc/passwd"`. What does /bin/sh do?',
      'Same `img` and `k`. What is the output pixel at row 1, col 2?',
      '`dark` (above) runs from 0 to 93. Which line gives the same hump?',
      'In the code above, the attacker wants a valid `csrf` value.',
      'so they know the server called `reset_token()` above within the same minute.',
      'Copy `pt_challenge.py` from the lesson, run it, and paste the flag.',
      "Using the lesson's example table, when is Joan's oil due?",
      'Run STRIDE on the original `/ping`.',
      'Before reading on: which of these bodies make the handler move money?',
    ]) expect(leansOn(prompt)).not.toEqual([]);
  });

  test('"above" as a place, and code in the prompt, are left alone', () => {
    for (const prompt of [
      'The temperature needle creeps above its usual spot. Why?',
      'You can see the top of his head above the rubber.',
      'One white pixel directly **above** the center (2, 2).',
      'the rest of the outline is above 150.',
      'bright sky (above) meets dark road (below).',
      'Upload stores the ORIGINAL `f.filename` as a label.',
      'What does this print?\n```python\n# same as above\nprint(1)\n```',
      'Two keypoints have the same best distance.',
    ]) expect(leansOn(prompt)).toEqual([]);
  });

  test('the warning names where the prompt sits and what to do', () => {
    expect(standaloneWarnings({prompt: 'Same row, now blurred.'}, 'questions[2]')).toEqual([
      'questions[2].prompt: leans on the lesson (starts "Same …"); a review asks it alone, so put what it points at in the prompt or its figure',
    ]);
    expect(standaloneWarnings({prompt: 'What does `ls` print?'}, 'question')).toEqual([]);
  });
});
