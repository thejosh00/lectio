/**
 * Opening the database, and the schema it holds.
 *
 * One SQLite file per instance, `$LECTIO_DIR/lectio.db`. The server is the only
 * long-lived writer, but `lectio token` opens the same file from another process while
 * it runs, so the file is in WAL mode with a busy timeout.
 *
 * Migrations are a numbered list applied in order and recorded in `user_version`.
 * Append to the list; never edit an entry that has shipped.
 */
import {Database} from 'bun:sqlite';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {AppError, EXIT_UNAVAILABLE} from '../core/errors.ts';
import {BACKUP_DIR, labelledName, takeBackup} from './backup.ts';
import {PRIVATE_DIR, PRIVATE_FILE, dbFiles, tighten} from './fileModes.ts';

export const DB_FILE = 'lectio.db';

const MIGRATIONS: string[] = [
  `
  CREATE TABLE tokens   (token TEXT PRIMARY KEY, actor TEXT NOT NULL, created TEXT NOT NULL);
  CREATE TABLE sessions (id TEXT PRIMARY KEY, created TEXT NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE subjects (
    id              TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    goal            TEXT NOT NULL DEFAULT '',
    level           TEXT NOT NULL,
    minutes_per_day INTEGER NOT NULL DEFAULT 15,
    days            TEXT NOT NULL DEFAULT 'daily',
    note            TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL,
    added           TEXT NOT NULL,
    changed         TEXT NOT NULL
  );

  CREATE TABLE concepts (
    id          TEXT PRIMARY KEY,
    subject_id  TEXT NOT NULL REFERENCES subjects(id),
    key         TEXT NOT NULL,
    title       TEXT NOT NULL,
    summary     TEXT NOT NULL DEFAULT '',
    prereqs     TEXT NOT NULL DEFAULT '[]',
    position    INTEGER NOT NULL,
    status      TEXT NOT NULL,
    introduced  TEXT,
    added       TEXT NOT NULL,
    changed     TEXT NOT NULL,
    UNIQUE (subject_id, key)
  );

  CREATE TABLE concept_memory (
    concept_id   TEXT PRIMARY KEY REFERENCES concepts(id),
    stability    REAL NOT NULL,
    difficulty   REAL NOT NULL,
    reps         INTEGER NOT NULL,
    lapses       INTEGER NOT NULL,
    last_review  TEXT NOT NULL,
    due          TEXT NOT NULL
  );

  CREATE TABLE agent_runs (
    id        TEXT PRIMARY KEY,
    actor     TEXT NOT NULL,
    started   TEXT NOT NULL,
    finished  TEXT,
    outcome   TEXT,
    made      TEXT NOT NULL DEFAULT '{}',
    retro     INTEGER NOT NULL DEFAULT 0,
    summary   TEXT NOT NULL DEFAULT '',
    -- Beyond the plan's schema: the contract version the run started under, so the
    -- context can say when a shipped change has given the tutor something new to read.
    contract_version TEXT
  );

  CREATE TABLE lessons (
    id                TEXT PRIMARY KEY,
    subject_id        TEXT NOT NULL REFERENCES subjects(id),
    day               TEXT NOT NULL,
    title             TEXT NOT NULL,
    objectives        TEXT NOT NULL,
    estimated_minutes INTEGER NOT NULL,
    rationale         TEXT NOT NULL,
    hypothesis        TEXT,
    verdict           TEXT,
    sources           TEXT NOT NULL DEFAULT '[]',
    run_id            TEXT REFERENCES agent_runs(id),
    added_by          TEXT NOT NULL,
    state             TEXT NOT NULL,
    added             TEXT NOT NULL,
    opened            TEXT,
    finished          TEXT,
    active_seconds    INTEGER NOT NULL DEFAULT 0,
    version           INTEGER NOT NULL DEFAULT 1,
    UNIQUE (subject_id, day)
  );

  CREATE TABLE lesson_concepts (
    lesson_id   TEXT NOT NULL REFERENCES lessons(id),
    concept_id  TEXT NOT NULL REFERENCES concepts(id),
    role        TEXT NOT NULL,
    PRIMARY KEY (lesson_id, concept_id)
  );

  CREATE TABLE blocks (
    id           TEXT PRIMARY KEY,
    lesson_id    TEXT NOT NULL REFERENCES lessons(id),
    position     INTEGER NOT NULL,
    type         TEXT NOT NULL,
    approach     TEXT NOT NULL,
    concepts     TEXT NOT NULL DEFAULT '[]',
    body         TEXT NOT NULL,
    version      INTEGER NOT NULL DEFAULT 1,
    seen_seconds INTEGER NOT NULL DEFAULT 0,
    interactions INTEGER NOT NULL DEFAULT 0,
    completed    INTEGER NOT NULL DEFAULT 0,
    errors       INTEGER NOT NULL DEFAULT 0,
    last_error   TEXT
  );
  CREATE INDEX blocks_by_lesson ON blocks(lesson_id, position);

  CREATE TABLE assets (
    id        TEXT PRIMARY KEY,
    mime      TEXT NOT NULL,
    bytes     INTEGER NOT NULL,
    added_by  TEXT NOT NULL,
    added     TEXT NOT NULL
  );

  CREATE TABLE questions (
    id           TEXT PRIMARY KEY,
    subject_id   TEXT NOT NULL REFERENCES subjects(id),
    lesson_id    TEXT REFERENCES lessons(id),
    type         TEXT NOT NULL,
    aim          TEXT NOT NULL,
    prompt       TEXT NOT NULL,
    body         TEXT NOT NULL,
    explanation  TEXT NOT NULL,
    hints        TEXT NOT NULL DEFAULT '[]',
    difficulty   INTEGER NOT NULL,
    variant_of   TEXT REFERENCES questions(id),
    run_id       TEXT REFERENCES agent_runs(id),
    added_by     TEXT NOT NULL,
    status       TEXT NOT NULL,
    version      INTEGER NOT NULL DEFAULT 1,
    added        TEXT NOT NULL,
    changed      TEXT NOT NULL
  );
  CREATE INDEX questions_by_subject ON questions(subject_id, status);

  CREATE TABLE question_concepts (
    question_id TEXT NOT NULL REFERENCES questions(id),
    concept_id  TEXT NOT NULL REFERENCES concepts(id),
    PRIMARY KEY (question_id, concept_id)
  );
  CREATE INDEX question_concepts_by_concept ON question_concepts(concept_id);

  CREATE TABLE quizzes (
    id          TEXT PRIMARY KEY,
    subject_id  TEXT NOT NULL REFERENCES subjects(id),
    day         TEXT NOT NULL,
    kind        TEXT NOT NULL,
    lesson_id   TEXT REFERENCES lessons(id),
    rationale   TEXT NOT NULL DEFAULT '',
    run_id      TEXT REFERENCES agent_runs(id),
    added_by    TEXT NOT NULL,
    state       TEXT NOT NULL,
    added       TEXT NOT NULL,
    opened      TEXT,
    finished    TEXT
  );
  CREATE UNIQUE INDEX quizzes_one_daily ON quizzes(subject_id, day) WHERE kind IN ('daily', 'placement');

  CREATE TABLE quiz_items (
    quiz_id     TEXT NOT NULL REFERENCES quizzes(id),
    position    INTEGER NOT NULL,
    question_id TEXT NOT NULL REFERENCES questions(id),
    role        TEXT NOT NULL,
    PRIMARY KEY (quiz_id, position)
  );

  CREATE TABLE attempts (
    id                TEXT PRIMARY KEY,
    question_id       TEXT NOT NULL REFERENCES questions(id),
    question_version  INTEGER NOT NULL,
    context           TEXT NOT NULL,
    lesson_id         TEXT REFERENCES lessons(id),
    quiz_id           TEXT REFERENCES quizzes(id),
    role              TEXT,
    attempt_no        INTEGER NOT NULL,
    answer            TEXT NOT NULL,
    shown_order       TEXT,
    score             REAL,
    graded_by         TEXT,
    confidence        TEXT NOT NULL,
    hints_used        INTEGER NOT NULL DEFAULT 0,
    seconds           INTEGER NOT NULL,
    misconception     TEXT,
    gap_hours         REAL,
    counts_for_memory INTEGER NOT NULL,
    agent_score       REAL,
    agent_note        TEXT,
    void              INTEGER NOT NULL DEFAULT 0,
    at                TEXT NOT NULL
  );
  CREATE INDEX attempts_by_question ON attempts(question_id, at);
  CREATE INDEX attempts_by_quiz ON attempts(quiz_id);
  CREATE INDEX attempts_by_time ON attempts(at);

  CREATE TABLE feedback (
    id          TEXT PRIMARY KEY,
    target      TEXT NOT NULL,
    target_id   TEXT NOT NULL,
    kind        TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    actor       TEXT NOT NULL,
    at          TEXT NOT NULL,
    reply       TEXT,
    resolved    TEXT,
    replied_at  TEXT
  );
  CREATE INDEX feedback_by_target ON feedback(target, target_id);
  CREATE INDEX feedback_by_time ON feedback(at);

  CREATE TABLE note_versions (
    scope    TEXT NOT NULL,
    version  INTEGER NOT NULL,
    body     TEXT NOT NULL,
    actor    TEXT NOT NULL,
    note     TEXT NOT NULL DEFAULT '',
    at       TEXT NOT NULL,
    PRIMARY KEY (scope, version)
  );

  CREATE TABLE proposals (
    id            TEXT PRIMARY KEY,
    number        INTEGER NOT NULL UNIQUE,
    title         TEXT NOT NULL,
    area          TEXT NOT NULL,
    problem       TEXT NOT NULL,
    change        TEXT NOT NULL,
    success       TEXT NOT NULL,
    evidence      TEXT NOT NULL DEFAULT '[]',
    support       INTEGER NOT NULL DEFAULT 1,
    protected     INTEGER NOT NULL DEFAULT 0,
    priority      TEXT NOT NULL DEFAULT 'normal',
    status        TEXT NOT NULL,
    proposed_by   TEXT NOT NULL,
    run_id        TEXT REFERENCES agent_runs(id),
    branch        TEXT,
    commit_sha    TEXT,
    shipped_at    TEXT,
    outcome       TEXT,
    outcome_note  TEXT,
    added         TEXT NOT NULL,
    changed       TEXT NOT NULL,
    -- Beyond the plan's schema, and no longer used: whether an approval acknowledged
    -- protected paths. Migrations are never edited, so the columns stay.
    acknowledged  INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE proposal_comments (
    id           TEXT PRIMARY KEY,
    proposal_id  TEXT NOT NULL REFERENCES proposals(id),
    actor        TEXT NOT NULL,
    kind         TEXT NOT NULL,
    body         TEXT NOT NULL,
    at           TEXT NOT NULL
  );
  CREATE INDEX proposal_comments_by_proposal ON proposal_comments(proposal_id, at);

  CREATE TABLE events (
    seq       INTEGER PRIMARY KEY AUTOINCREMENT,
    at        TEXT NOT NULL,
    actor     TEXT NOT NULL,
    entity    TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    change    TEXT NOT NULL
  );

  -- Beyond the plan's schema: small facts the app keeps about itself, such as when the
  -- learner last looked at the tutor's replies and which commit the server runs.
  CREATE TABLE marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  `
  -- When the tutor accepted the current build of a proposal it filed. Cleared by each new
  -- hand-back, so every build is checked by the one who asked for it.
  ALTER TABLE proposals ADD COLUMN accepted_at TEXT;
  `,
  `
  -- The tutor's probability that the first try at this item scores 1 (M11). Null when it
  -- gave none, as on every quiz written before predictions.
  ALTER TABLE quiz_items ADD COLUMN predicted REAL;
  `,
  `
  -- M12: the examiner's checkups. The app draws which concepts a checkup asks about and
  -- keeps the draw here, so nobody can choose or recompute it; quiz_id is the checkup
  -- the examiner then wrote for it.
  CREATE TABLE exam_plans (
    id          TEXT PRIMARY KEY,
    subject_id  TEXT NOT NULL REFERENCES subjects(id),
    day         TEXT NOT NULL,
    concepts    TEXT NOT NULL,
    quiz_id     TEXT REFERENCES quizzes(id),
    run_id      TEXT REFERENCES agent_runs(id),
    created     TEXT NOT NULL,
    UNIQUE (subject_id, day)
  );
  CREATE UNIQUE INDEX quizzes_one_exam ON quizzes(subject_id, day) WHERE kind = 'exam';
  `,
  `
  -- M13: the living playbook. A version that restores an earlier one says which, so the
  -- restored lines keep the owners they had; each lesson records the playbook version it
  -- was written under (null before the playbook).
  ALTER TABLE note_versions ADD COLUMN restored_from INTEGER;
  ALTER TABLE lessons ADD COLUMN playbook_version INTEGER;
  `,
  `
  -- M14: two-arm lessons. A lesson may name an experiment and tag some blocks with an arm;
  -- the app picks which arm the learner sees and keeps the pick in its own table, so it is
  -- read only where it is meant to be (the learner's view, and measures of finished lessons).
  CREATE TABLE experiments (
    name        TEXT PRIMARY KEY,
    subject_id  TEXT NOT NULL REFERENCES subjects(id),
    arms        TEXT NOT NULL,
    status      TEXT NOT NULL,
    verdict     TEXT,
    opened      TEXT NOT NULL,
    closed      TEXT
  );
  CREATE TABLE lesson_arms (
    lesson_id  TEXT PRIMARY KEY REFERENCES lessons(id),
    arm        TEXT NOT NULL
  );
  ALTER TABLE lessons ADD COLUMN experiment TEXT;
  ALTER TABLE blocks ADD COLUMN arm TEXT;
  `,
  `
  -- M16: the media type a proposal adds (a block type such as widget or video), so its
  -- outcome can be judged from that type's measure rather than from an impression.
  ALTER TABLE proposals ADD COLUMN media TEXT;
  `,
  `
  -- #4: the labels an SVG asset gives the reader (its <text> elements), for its block's time
  -- estimate. NULL until counted: assets stored before this are counted from their bytes.
  ALTER TABLE assets ADD COLUMN labels INTEGER;
  `,
  `
  -- M19: a picture a question asks about, and one shown with its answer: JSON {asset|mermaid, alt}.
  ALTER TABLE questions ADD COLUMN figure TEXT;
  ALTER TABLE questions ADD COLUMN answer_figure TEXT;
  `,
  `
  -- M20: which concepts an experiment's retention counts: those its lessons introduce ('new'), or
  -- every concept they teach ('taught'), so a comparison on ideas already met can be measured.
  ALTER TABLE experiments ADD COLUMN counts TEXT NOT NULL DEFAULT 'new';
  `,
  `
  -- The otto change a build went back as ('<run>/<n>'): it is reviewed and landed there.
  ALTER TABLE proposals ADD COLUMN otto_change TEXT;
  `,
  `
  -- M28: the learner's chat. A chat is about one lesson, or one answered question (its attempt).
  -- Its messages are the only record of what was said: each turn sends the whole transcript.
  CREATE TABLE chats (
    id          TEXT PRIMARY KEY,
    subject_id  TEXT NOT NULL REFERENCES subjects(id),
    target      TEXT NOT NULL,
    lesson_id   TEXT REFERENCES lessons(id),
    attempt_id  TEXT REFERENCES attempts(id),
    question_id TEXT REFERENCES questions(id),
    started     TEXT NOT NULL,
    changed     TEXT NOT NULL
  );
  CREATE INDEX chats_by_lesson ON chats(lesson_id);
  CREATE INDEX chats_by_question ON chats(question_id);
  CREATE TABLE chat_messages (
    chat_id     TEXT NOT NULL REFERENCES chats(id),
    seq         INTEGER NOT NULL,
    role        TEXT NOT NULL,
    text        TEXT NOT NULL,
    at          TEXT NOT NULL,
    model       TEXT,
    seconds     REAL,
    error       TEXT,
    PRIMARY KEY (chat_id, seq)
  );
  `,
  `
  -- M29: time with the chat panel open, kept apart from a lesson's reading time; and the learner's
  -- one-tap reaction to a reply ('helpful' or 'wrong').
  ALTER TABLE chats ADD COLUMN seconds REAL NOT NULL DEFAULT 0;
  ALTER TABLE chat_messages ADD COLUMN reaction TEXT;
  `,
  `
  -- #9: the learner's own forgetting scale per subject, fitted from their delayed outcomes:
  -- a multiplier on elapsed time in the FSRS forgetting curve (1: plain FSRS).
  CREATE TABLE memory_fit (
    subject_id       TEXT PRIMARY KEY REFERENCES subjects(id),
    forgetting_scale REAL NOT NULL,
    n                INTEGER NOT NULL,
    brier_default    REAL,
    brier_fitted     REAL,
    fitted_at        TEXT NOT NULL
  );
  `,
  `
  -- #13: which cloze blank showed which wrong idea, as JSON {blank: tag}. misconception keeps the first.
  ALTER TABLE attempts ADD COLUMN part_misconceptions TEXT;
  `,
];

export interface OpenOptions {
  busyTimeoutMs?: number;
}

/** Open (creating if need be) and bring the schema up to date. `:memory:` works for tests. */
export function openDatabase(path: string, options: OpenOptions = {}): Database {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), {recursive: true, mode: PRIVATE_DIR});
    // Create the file 0600 before SQLite does (it would use the umask); SQLite gives
    // the -wal and -shm it creates the database file's mode.
    writeFileSync(path, '', {flag: 'a', mode: PRIVATE_FILE});
    tighten(path, PRIVATE_FILE);
  }
  // A database a newer lectio wrote is not this build's to touch. Its version is read through a
  // read-only connection, so refusing writes nothing: closing it cannot checkpoint a leftover -wal.
  const peek = path === ':memory:' ? undefined : new Database(path, {readonly: true});
  const found = peek === undefined ? 0 : (peek.query('PRAGMA user_version').get() as {user_version: number}).user_version;
  peek?.close();
  if (found > MIGRATIONS.length) {
    throw new AppError(`${path} is at schema version ${found}, but this lectio only knows up to version ${MIGRATIONS.length}: a newer lectio wrote it. Nothing was changed. Run that newer lectio, or restore a backup from ${join(dirname(path), BACKUP_DIR)}`, EXIT_UNAVAILABLE);
  }
  const db = new Database(path, {create: true, strict: true});
  db.exec('PRAGMA journal_mode = WAL');
  if (path !== ':memory:') for (const file of dbFiles(path)) tighten(file, PRIVATE_FILE);
  db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))}`);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, path);
  return db;
}

export const SCHEMA_VERSION = MIGRATIONS.length;

/** For a test to build a database as an older lectio left it. */
export const migrationsUpTo = (version: number) => MIGRATIONS.slice(0, version);

function migrate(db: Database, path: string): void {
  const current = (db.query('PRAGMA user_version').get() as {user_version: number}).user_version;
  // Migrations only go forward, and they run on the learner's real data when a landed change
  // restarts the server, so the way back is taken first. A new database has nothing to lose.
  if (path !== ':memory:' && current > 0 && current < MIGRATIONS.length) {
    takeBackup(db, join(dirname(path), BACKUP_DIR), labelledName(`pre-migration-v${current}`, new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')));
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }).immediate();
  }
}

export function getMark(db: Database, key: string): string | undefined {
  return (db.query('SELECT value FROM marks WHERE key = ?').get(key) as {value: string} | null)?.value;
}

export function setMark(db: Database, key: string, value: string): void {
  db.query('INSERT INTO marks (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
