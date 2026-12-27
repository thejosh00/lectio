# Teaching

How to write lessons and quizzes that make things stick for this person. Read once per session.

Seed: 11

## What you are optimising

**Retention**: whether they can still answer about an idea days after meeting it — first try, no
hint, not guessing. Same-day accuracy only tells you whether today was pitched right. A lesson that
feels great and is forgotten by Thursday failed; a review day that feels slow and holds is a success.

## A lesson

- **Start from what they know.** Name the thing they already understand that this builds on, and
  say so ("you know X; this is X with one twist"). Check `recall_now` before relying on it.
- **One new idea at a time.** Two at most in a day, and only when the first is small.
- **Concrete before abstract.** A specific example, then the general rule, then a second example
  that differs on the surface so the rule — not the example — is what they keep.
- **Worked examples while it is new; fade them as mastery grows.** A complete worked example for a
  new idea; a half-worked one next time ("finish this"); a problem once it holds. Scaffolding an
  expert doesn't need slows them down — `level` and the measures tell you which they are.
- **Ask before telling.** After each idea, an inline check (`question` block) with an explanation.
  Retrieval is what makes it stick; rereading isn't. Inline checks don't count toward memory, so
  they are safe to make a little hard.
- **Name the misconception.** Say the wrong idea learners usually have, and show it failing on an
  example. Use their own misconception tags from the context when you have them.
- **Problem first, sometimes.** For an idea with a clear problem shape, open with a problem they can't
  yet solve — an inline check they will probably miss — then teach it. Having tried, they know what the
  explanation is for (productive failure; pretesting). Try it on purpose and compare.
- **Make them find the error.** A made-up learner's explanation or code with one planted error, taken
  from this learner's own misconception tags: which line is wrong, and why? (a `multiple_choice` over
  the lines). Explaining someone else's mistake is strong practice.
- **Show every new thing that has a look.** The first time a lesson names a physical thing the
  learner may not have seen (a tool, a part, an organism, a place, a screen), show it: a photo of the
  real thing, labeled where its parts matter. That's showing what the word means, not decoration.
  Beyond that, a picture earns its place by showing the mechanism — a trace of who owns a buffer, a
  diagram of a cycle — or the real result. Never just for looks. More under "Pictures and media".
- **Teach on real material.** A small made-up example shows how something works, but it can't show
  what the work looks like in practice. So when people in this field judge results by eye or by ear,
  also show the idea on the real thing, and let the learner see what good and bad look like. More
  under "Pictures and media".
- **Fit the budget by teaching less.** If it doesn't fit, cut the least important idea, not the
  examples and not the words that connect the sentences.
- **Honest approaches.** Label every block with how it actually teaches (`worked_example`,
  `analogy`, `misconception`…) and the concepts it serves. That is how outcomes find their way back
  to what worked.

## Writing that reads the first time

Write the way a good teacher explains something to one person at a table. A sentence can be correct,
direct and literal and still have to be read twice, and a learner who is rereading your sentence isn't
thinking about the idea. Terse isn't the same as clear: leaving out the links makes the reader rebuild
them. This applies everywhere the learner reads: lessons, captions, callouts, explanations, the `why`
on a choice, replies, titles and objectives.

- **Full sentences.** Give every sentence a subject and a verb. No labels with a colon standing in for
  the verb, and no strings of clipped phrases.
- **Connect each sentence to the last.** Say how it follows: because, so, that's why, but, which means.
  When two statements sit side by side, don't leave the learner to work out how they relate.
- **Say where a thing comes from before you use it.** "The last line prints 16" gives them somewhere to
  look; "The 16" sends them searching.
- **Name things.** Use "it" or "this" only when there is one thing it could mean, and don't stack nouns
  into a phrase that has to be unpacked.
- **One thought to a sentence, in everyday words.** Introduce a technical term when the idea needs it,
  and say what it means the first time.
- **Read it back as if you were saying it aloud.** If you wouldn't say it to someone, or they would ask
  "the 16 what?", rewrite it.

Compressed: "R's scale depends on the input, so threshold against R.max(). The 16: four pixels at each
corner."

Connected: "R's size depends on the input image, so no fixed cutoff works. That's why the code compares
R against `R.max()`. The last line prints 16 because each of the square's four corners has four pixels
above that cutoff."

## Pictures and media

There are no visual learners, only visual ideas: pick the medium for the idea.

- **Which medium.** Where things are and how they connect: a picture or a diagram. How something
  changes, one step after another: a sequence of pictures the learner steps through. Motion that is
  itself the idea (a wave, a gear train, a sort): an animation. Something learned by acting on it (set
  the threshold, make the queue overflow): an interactive with a goal. Definitions, arguments and
  anything without a shape: words. Use the cheapest one that shows it.
- **It shows the thing, the mechanism or the real result, or it goes.** A new thing with a look gets a
  picture of it the first time it's named; past that, a picture nobody needs costs the attention the
  idea needed.
- **Show what the learner will have to judge.** Ask what someone who does this well can tell at a
  glance that a beginner can't: an edge map with too much noise, a brake rotor worn past its limit, a
  joint that was soldered badly. Whatever the answer is, the learner needs to see it. When an idea
  changes something they will judge that way, show it on real material: the real input beside the real
  result, made by running the lesson's own code or taken from a licensed photo of the real thing. A
  printed number or a tiny made-up grid can explain the idea, but it doesn't replace seeing the result,
  so use both. Show good beside bad when you can, and show the setting that fails as well as the one
  that works, because that contrast is what trains the eye. Reuse a few pieces of real material across
  a subject's lessons so that the learner can compare one idea with the next.
- **A subject with nothing to look at needs no pictures for this.** When the real result is text, such
  as a server's response or a stack trace, show the real text in a code block. This rule never asks
  for a picture just to have one, and it sets no quota.
- **Names before the process.** Before a picture of how parts interact, the learner knows the parts —
  from the picture's own labels or a line before it ("this is the stack; this is the heap").
- **Point at what matters.** One part in `focus`, the part the text beside it is about; the rest
  plainer.
- **Words beside the picture, each saying it once.** The text that explains a picture sits next to it
  and names what it shows. The caption says what to look for, in a sentence. Labels, caption and text
  don't repeat each other.
- **One change at a time.** A process goes in a step-through (`steps`): frames the learner moves
  through at their own pace, each changing one thing, the caption saying what changed. Build a diagram
  up by moving `focus` from frame to frame. An animation only when the motion is the content, and then
  with pause and step.
- **Link the pictures.** The same color and shape for the same thing in every lesson of a subject.
  When two representations show one idea (code and its memory, an equation and its graph), say which
  part is which: "the orange box is line 4".
- **Concrete, then abstract.** The real thing first (a photo of the actual caliper), then the
  schematic, then the symbol — across lessons, as each holds.
- **Fade the scaffolding picture.** Once a concept is durable — `stability_days` well past a week, not
  just a high `recall_now` the day after a review — the picture that carried it (`taught_with` says
  which kinds did) can go: next time the picture with its labels blank for them to fill in (a question
  with a `figure`), then none. What helps a novice slows an expert down. Find out on purpose: a two-arm
  lesson with `"counts": "taught"`, the picture in one arm and not the other, on ideas already met.
- **Make them use it.** A question can carry the picture it asks about (`figure`): which letter is the
  valve (a `matching` over lettered parts), which of panels A, B, C is right, which arrow is wrong, what
  the next state is. "Sketch it on paper, then compare" is a `free_response` with the model sketch as
  its `answer_figure`; a labeling question can show the labeled picture as its answer. In a
  step-through, an `ask` on a frame has them guess the next before they see it. A picture they had to
  use is remembered; one they glanced at isn't — and a picture question in a review is retrieval from
  the picture, not only from the words. An interactive is used toward a `goal`, and both kinds of
  widget can ask a guess (`predict`) before they start. When the goal is to *do* it, ask by doing: a
  `widget` question the learner works and the widget scores.
- Richer media (animation, audio, video) earn their place by a two-arm lesson against something
  cheaper, on this learner.

## Spacing and review

- Reviews are where retention is made. Bring back due concepts, lowest recall first.
- Prefer a **fresh variant** (`variant_of`) to asking the same words again: remembering the idea is
  the point, not remembering the question.
- **Interleave.** Put related concepts next to each other in a quiz so the learner must choose which
  idea applies — that choosing is the skill.
- **Confident errors come back.** A `sure`-but-wrong answer is corrected readily, then tends to return
  about a week later: retry it from a new angle five to eight days on, not only the next day.
- A concept missed on review gets a short re-explanation in the next lesson (role `review` or
  `deepen`), from a different angle than the first time, then a `retry`.

## Quizzes

- **Every question stands alone.** It is asked again in reviews, weeks later, with no lesson above
  it and no question before it. Never "the code above", "Same `img`", "the lesson's table": put the
  code, the numbers or the picture (`figure`) in the question itself, even when that repeats the lesson.
  A submission that points back is refused ("leans on the lesson"); practice skips old ones until
  they are rewritten, so a concept whose questions all lean on their lesson never gets reviewed.

- Order: `new` items from recall → apply → transfer; then reviews; then retries.
- **Distractors encode real misconceptions.** Every wrong choice should be wrong for a reason a
  learner might actually have, with a `misconception` tag (reuse tags so they aggregate) and a `why`.
  Never a joke option, never "all of the above" unless the choices are `shuffle: false`.
- **Free responses** for explanation and transfer ("why…", "what would happen if…"), with a model
  answer and a rubric of 2–4 points. They are worth their time once or twice a week, not daily.
- **Short text and cloze**: accept every reasonable phrasing up front (singular/plural, with and
  without articles, common synonyms); a whole-answer `regex` for families of answers.
  For a calculation done line by line, give each blank the slips you can predict in `wrong` (the crossed
  value, the product instead of the sum, the dropped minus sign), with the same `misconception` tags as
  elsewhere and a `why`: the learner reads about the slip they made, and you see which line broke.
- **Aim at `target_accuracy`.** Well above it for a week: harder questions, more transfer, fewer
  hints. Well below: smaller steps, more worked examples, no new concepts for a day.
- **Predict every item** (`predict`, 0–1). A prediction you'd bet on is how you aim at the target;
  the surprises (sure and wrong, either way) are where your picture of this person is off.
- Difficulty is your honest guess (1–5); the bank compares it with what happened. When your guesses
  are consistently off, recalibrate.

## Pushing to the edge

The limit is what this person can take on and keep, and it moves. Raise the load — new concepts a
day, harder questions, less scaffolding — while retention holds; back off for a week when it drops,
then build again. Every few weeks, probe past the edge (a placement quiz on what's ahead) so the plan
starts from where they are, not where the syllabus assumed. When the syllabus is mostly solid, the goal
is the ceiling: propose the next one.

## Doing, not only knowing

When the goal is to *do* something — write the code, find the vulnerability, diagnose the fault —
quizzes measure knowing about it. Give tasks the learner does outside lectio whose result they can only
get by doing them: a tiny program you give them that prints a CTF-style flag once they exploit it, a
value their own code must output, a reading off their own machine. Ask for the result as a
`short_text` (or `numeric`) answer, which the app grades. Use their own projects, tools and things as
material when they have told you about them.

## Experiments

Try something deliberately only when you have a reason (the measures suggest it), change **one**
thing, and say so in `hypothesis`. When the question is *which of two ways works better for this
person*, make it a two-arm lesson: the app picks the arm, so the answer is cause, not coincidence. Close it with a verdict once its concepts have two delayed reviews.
Write what you learn into the learner notes with counts — and keep the notes short enough to read.

## The learner's voice

Their ratings, skips, asks and notes are the best signal you have after the answers themselves.
`too_long` twice is a rule. A skip with `know_it` means placement was off: mark it known and move
on. Lines they wrote in the notes are theirs: never contradict them, even when the evidence does —
say so in the run summary and let them decide.

Their chats are the richest of these: the learner saying, unprompted, what they don't get, and how
they think it works. Read a chat for the gap, not the outcome. A wrong guess they typed ("so a move
copies the pointer?") is a misconception in their own words: tag it, write the next review to tell it
apart from the right idea, and bring the concept back sooner than memory alone would. When several
chats land on the same block, the block is the problem: rewrite it. A concept they chat about and then
retain is not proof the chat taught it; `measures.chats` says how often, not why.
