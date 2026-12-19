/** Every page the web app has, by name and hash route: what pages.pw.ts checks and realdiff screenshots. */
export interface Seeded {
  subject: string;
  lesson: string;
  quiz: string;
}

export const PAGES: Array<[string, (seeded: Seeded) => string]> = [
  ['today', () => '#/'],
  ['subjects', () => '#/subjects'],
  ['new-subject', () => '#/subjects/new'],
  ['subject', s => `#/subject/${s.subject}`],
  ['progress', () => '#/progress'],
  ['library', () => '#/library'],
  ['tutor', () => '#/tutor'],
  ['improvements', () => '#/improvements'],
  ['lesson', s => `#/lesson/${s.lesson}`],
  // A quiz's questions get the same checks, one by one, in flows.pw.ts.
  ['quiz-not-yet', s => `#/quiz/${s.quiz}`],
];
