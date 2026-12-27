# lectio — architecture

Last checked against: `bb2ca15` plus the R57 branch on 2026-12-27 for the tutor, examiner and builder rows, I5 and I6; `a5d1cf7` on 2026-12-25 for I16, the Chrome fallback and what a restore brings back (R61); the rest `5414085` plus the realdiff branch (your-data-both-builds M1) on 2026-12-19

## Purpose and boundaries

A personal tutor for one learner per instance: the app keeps the subjects, lessons, quizzes and
the gradebook, schedules reviews per concept with FSRS, its forgetting rate fitted per subject
to this learner (#9, `src/core/forgetting.ts`), and enforces who may do what. Three
skills run by otto do all the judgement: a tutor teaches, an examiner writes independent
checkups, and a builder builds the approved proposals to improve lectio itself.

The one model call in the app is the learner's chat (M28, `PLAN.md` §20): the server runs `claude -p`
with no tools and no token, and writes what it says into a transcript.

**Out of scope:** any other AI inside the app (no model SDK in `package.json`); more than one learner per
instance; the app changing its own code (the builder works in a git worktree and hands back an
otto change; you ship it). The design record is `PLAN.md`.

## Components and data flow

```mermaid
flowchart LR
  user[You, browser] -->|session cookie| server[lectio serve]
  you2[You, CLI] -->|you token| server
  tutor[otto: lectio-teach] -->|agent:tutor, client.json| cli[lectio CLI --json]
  exam[otto: lectio-examine] -->|agent:examiner, examiner.json| cli
  build[otto: lectio-build] -->|agent:builder| cli
  cli -->|HTTP| server
  server --> db[(sqlite, WAL)]
  server -->|/w/ sandboxed iframe| widget[Widgets]
  server -->|claude -p, no tools, stdin| model[claude CLI: the chat]
  build -.->|git worktree, otto change| repo[(lectio repo)]
```

| Component | Where | Does |
|---|---|---|
| CLI | `src/cli.ts`, `src/commands/`, `src/client.ts` | `serve`, `service`, `token`, `login` and the local checks run locally; the rest are HTTP calls |
| Local checks | `src/local/` | `figure check`, `widget check`, `tools` run where the tutor runs (headless Chrome if present). When a one-shot Chrome launch dies having printed nothing, by any signal, exit 133 or an error naming the sandbox, it is retried with `--no-sandbox`, and so is every later launch in that process, even if Chrome's own sandbox had worked before (`sandboxRefused`, `chrome` in `src/local/chrome.ts`; a5d1cf7). It is there because Chrome can't start its sandbox inside another one; `LECTIO_CHROME_NO_SANDBOX=1` asks for it from the start |
| Server | `src/server/server.ts` | Bun.serve: web bundle, the JSON API, event stream, assets, widget documents. At start, fits the forgetting rate of each subject that has memories and no fit yet (`ensureMemoryFits` in `src/db/memory.ts`) |
| Request guard | `src/server/hostCheck.ts` | Host/Origin check before every route except "/" and the static files, which carry no data and are served unguarded (`src/server/server.ts`) |
| Static files | `src/server/static.ts` | `/fonts/*`, `/katex/*`, `/mermaid/*`: the page's fonts, KaTeX and mermaid from the installed packages, not a CDN |
| Diagram check | `src/server/diagrams.ts` | Runs mermaid's parser when a lesson is written, so a broken diagram is refused |
| Standalone-question check | `src/core/standaloneLint.ts`, called from `readQuestion` in `src/core/submission.ts` | A question whose prompt points back at its lesson ("Same `img` as above") is refused in a lesson, quiz, checkup or question fix; practice (`assemblePractice` in `src/db/quizzes.ts`) skips old ones that do (cca7750) |
| API router | `src/server/api.ts`, `src/server/routes/` | Each route names the roles that may call it; the router refuses the rest |
| Roles | `src/core/permissions.ts` | `agent:builder` is the builder, `agent:examiner` the examiner, any other agent the tutor, `you` the learner |
| Chat | `src/server/chat.ts`, `src/db/chats.ts` (what it may see: the lesson or answered question, learner notes, concepts in memory, recent misses, syllabus), `src/core/chatContext.ts`, `src/chat/prompt.md`; in the page `src/web/Chat.tsx` (pages offer what's on screen with `useChatAbout` in `src/web/state.ts`) | A turn of the learner's chat: refuses checkups, builds the prompt from the lesson or answered question and the transcript, runs `claude -p` (one turn at a time, 120 s, killed when the page goes away), streams the reply |
| Background | `src/server/background.ts` | Hourly: daily backup, expire checkups that waited too long |
| Data layer | `src/db/` | Schema, migrations, auth, lessons, quizzes, memory, exams, proposals, events |
| Pure core | `src/core/` | Validation, schedule, FSRS wrapper (`src/core/memory.ts`, `ts-fsrs` pinned), the per-subject forgetting scale k that stretches FSRS's forgetting curve and its fit (`src/core/forgetting.ts`, #9), measures, errors |
| Blocks and questions | `src/blocks/`, `src/questions/` | One module per lesson block type and question type |
| Widget sandbox | `src/server/widgets.ts`, `src/core/widget.ts` | Serves widgets under a CSP sandbox: opaque origin, no requests from the page, but it can navigate itself away (I16) |
| Web app | `src/web/` | React 19, bundled by Bun from `src/web/index.html` |
| Service | `src/local/service.ts` | launchd agent per instance (macOS) |
| Skills | `skills/lectio-teach/`, `skills/lectio-examine/`, `skills/lectio-build/` | Each has a SKILL.md and a check.sh that wakes it only when there is work |
| Migration check | `scripts/check-migrations.ts` | Runs this checkout's migrations on a copy of your newest backup |
| Migration checks | `scripts/lib/migration-checks.ts` | The checks `check:migrations` and realdiff share: version a → b, `integrity_check`, `foreign_key_check`, no table gone or shrunk |
| realdiff | `scripts/realdiff.ts`, `scripts/realdiff-side.ts`, `scripts/lib/realdiff-pages.ts`, `scripts/realdiff.sb` | Runs base twice and head once, each a child bun from its own checkout under `realdiff.sb`, on its own copy of the newest daily backup at one fixed clock; compares every GET read and the `tests/browser/pages.ts` pages (screenshots by one chromium run outside the sandbox); base-vs-base differences are noise. `<out>/summary.txt` counts only, `<out>/detail/` the responses and PNGs |
| realdiff history | `scripts/realdiff-history.ts` | `realdiff:history -- --since <date> <out>`: parent vs commit, in temporary worktrees, for each first-parent commit on main since the date; one counts line per commit |

## Where state lives

| State | Where | Survives a crash? | Backed up? |
|---|---|---|---|
| The database (subjects, lessons, attempts, memory, checkups, proposals, tokens, sessions, settings, events) | lectio.db in the data directory (`--dir`, else LECTIO_DIR, else ~/.lectio; `src/config.ts`) | yes: WAL, busy timeout 5 s | daily VACUUM INTO backups/, newest 14 kept (`src/db/backup.ts`). A daily backup that fails only logs, so one that has stopped for 36 hours is said aloud: `backupStatus` in `src/db/backup.ts` (I26) |
| The forgetting-rate fit (`memory_fit`: per subject the scale k, n outcomes, Brier plain and fitted, `fitted_at`; `src/db/database.ts`) | in the database, so as above. Refitted (`refitMemory` in `src/db/memory.ts`) whenever a concept's memory is recomputed (`refreshMemory`) and when a checkup finishes; k is 1 (plain FSRS) below `memory_fit_min_n`, default 30 | yes | with the database |
| Chats (`chats` with the seconds the panel was open, `chat_messages` with the learner's reaction to each reply) | in the database, so as above | yes | with the database |
| The chat's working folder | chat/ in the data directory: empty, so `claude` finds no CLAUDE.md or project settings | n/a | no |
| Uploaded assets | assets/ in the data directory, by sha256 | yes: immutable files | copied once into the backups (`src/db/backup.ts`) |
| CLI tokens | client.json (you, tutor, builder); examiner.json (examiner only) (`src/client.ts`) | n/a | no |
| Server log (service only) | logs/ in the data directory | n/a | no |

Migrations are an append-only numbered list in `src/db/database.ts`, each run in its own
transaction and recorded in PRAGMA user_version; there are no down migrations. A bad one is
guarded against two ways: before migrating an existing database the server takes a
`pre-migration-v<n>` backup; and `bun run check:migrations` runs the new migrations on a copy of
your newest backup and fails if a table or rows vanish, integrity or foreign keys break, or the
API stops answering. A database at a higher version than the code knows is refused before any write (exit 4), so an older build never runs on a newer schema. Undoing one means `lectio backup restore <file>` (server stopped). It first checks the db's write lock and refuses with exit 4, touching no file, if anything holds it; then runs `PRAGMA wal_checkpoint(TRUNCATE)` and refuses (exit 4) if it is busy or leaves frames behind; then `VACUUM INTO`s the replaced db, `-wal` included, as `lectio.db.before-restore` (checked with `quick_check`, as backups are) before putting the backup in place (`restoreBackup` in `src/db/backup.ts`). The CLI's probe of the configured URL stays as a first, weaker guard.

## Trust boundaries

Auth is attribution (`src/db/auth.ts`): a token names an actor; its role decides what the server allows.

| Actor | Gets in by | Can | Can't |
|---|---|---|---|
| You (learner) | `you` token, or a session cookie traded for one in the browser; a session ends 30 days after it was made (`SESSION_LIFETIME_DAYS` in `src/db/auth.ts`, cookie Max-Age the same) and when `you` is revoked | everything that is the learner's: subjects, open/finish/skip lessons, answer, self-grade, dispute, give feedback, ask, settings; approve, decline, defer, answer, request changes on and ship proposals; chat (`src/server/routes/chats.ts`, writes allow only the learner): start a chat, send a turn, react to a reply, record time in the panel, and read transcripts (`GET /api/chats`, `/api/chats/:ref`, which the tutor and builder may also read, the examiner never). Also what the tutor writes: lessons, quizzes, the syllabus, notes, the playbook, assets (the routes allow both; no handler refuses the learner); file, withdraw and comment on proposals | the agents' own writes: open runs, fix or retire questions, fix blocks, re-grade, reply to feedback, verdicts, write checkups, support, claim, submit, review or judge proposals |
| Tutor (`agent:*`) | its token in client.json | read the learner's chats (`chats_since_last_run`) and answer a chat reply marked wrong; open runs; write lessons, quizzes, the syllabus, notes, the playbook, assets; fix blocks, fix or retire questions; re-grade free-response attempts; reply to feedback; record verdicts, close experiments; file, support, withdraw and comment on proposals, review the build of ones it filed, judge shipped ones. Reads a finished checkup's results once, and finished checkups' per-concept counts in every run (`measures.exams.by_concept`: counts, never the questions) | answer or self-grade attempts, approve or ship proposals, claim or submit builds, sign in to the web app, see anything of a checkup before it's finished, counts included (I5) |
| Examiner (`agent:examiner`) | its own examiner.json or LECTIO_TOKEN | read its own routes (syllabus, objectives, drawn concepts); write checkups, its runs, fixes and replies on its checkups; hear its own checkups' events on `/api/events` | read lessons or the tutor's data, through the API, the event stream, widgets (`/w/:id`) or assets (`/assets/:id`) (I6) |
| Builder (`agent:builder`) | its token | read everything but checkups (finished checkups' per-concept counts are in the measures it reads); file, support, withdraw, comment on, claim, ask about and submit proposals | write anything else: lessons, quizzes, notes, grades, replies, assets, runs; approve its own work |
| The chat's model (`claude -p`) | started by the server per turn, with the learner's own `claude` sign-in | produce text, which the server saves as the reply | anything else: no tools, no MCP servers, no settings or skills, no lectio token, no session kept; it sees one lesson or one answered question, never a checkup (`src/server/chat.ts`, `src/db/chats.ts`) |
| Anyone with shell access as you | `lectio token <actor>` opens the database directly | issue any token; `lectio token list` (actor and created, never a token); `lectio token revoke <actor>` (user-only: refused with exit 3 when the CLI's configured token is an agent's; revoking `you` also deletes every session) | (outside the model) |
| The network | binds 127.0.0.1 unless listen_host is set; Host must be loopback with our port or in allowed_hosts; writes with a foreign Origin get 403 | fetch "/" and the static files under any Host (no data); with an accepted Host, `/api/health` (`ok`, `version`, the running `commit` (or null) and the server's `started` time, and the daily backup's `lastBackup` and `backupStale`: times and a flag, no data) and the widget libraries (`/w/lib/:name`: d3, p5) with no token; the rest of the API only with a token or cookie | DNS-rebind the API |

realdiff runs code nobody has reviewed yet against a copy of your data. Each side runs under
`scripts/realdiff.sb`, deny by default: it may read the system, bun's install prefix, its checkout,
node_modules (and the listing of the folder holding it) and realdiff's scripts; read and write only
its own copy; and reach only this machine. Seatbelt's "localhost" is every address of this machine,
so a side could reach a service bound to the machine's LAN address. The screenshotting chromium and
realdiff itself run outside the profile; they read the copy, never your data directory beyond the
backup they copy (`tests/e2e/realdiff.test.ts` plants a `$HOME/.lectio` and checks both refusals).

Secrets on disk: tokens in the database and in client.json/examiner.json. Data directory and
backups 0700, database, -wal, -shm, backups and client.json 0600; token files are written 0600;
`lectio serve` tightens looser ones on start (`src/db/fileModes.ts`). The set it tightens does
not include examiner.json, assets/ or logs/.

A backup holds the tokens and sessions of its day, so restoring one brings back any revoked since
(`restoreBackup` in `src/db/backup.ts` puts the file back as it was): revoke them again after a restore.

## Invariants

| # | Invariant | Enforced by |
|---|---|---|
| I1 | Every write route names who may make it | `tests/guard/permissions.test.ts`: "every write names who may make it" |
| I2 | No agent writes attempts, creates feedback, or approves, declines or ships a proposal | `tests/guard/permissions.test.ts`: "no agent writes attempts, creates feedback, or approves, declines or ships a proposal" |
| I3 | Every learner-only command is refused for an agent with exit 2 | `tests/e2e/m2-quizzes.test.ts`: "every learner-only command is refused for an agent with exit 2, and says whose it is" |
| I4 | Only a `you` token signs in to the web app | `tests/e2e/m3-web.test.ts`: "a browser signs in with a you token and gets a session cookie; agent tokens are refused" |
| I5 | The tutor and builder see nothing of an open checkup, not even a count: no reply they can read changes while the learner answers it. Its answers enter the measures for everyone, the learner too, only once it is finished (`examFacts` in `src/db/measures.ts`), and those of one that expired half done never do. Of a finished one the tutor sees the results once, in its context, and per-concept counts stay in the measures (`src/core/measures.ts`) | `tests/guard/exam-isolation.test.ts`: "while a checkup is open, no GET and no event shows the tutor or the builder anything of it", "once it is finished, the tutor sees its results in the context, and nowhere else"; `tests/guard/tutor-examiner-apart.test.ts`: "while a checkup is being answered, nothing the tutor or the builder reads changes, not even a count" (every GET reply compared whole), "a checkup that expired half answered counts for nobody"; `tests/e2e/p8-exam-by-concept.test.ts` for the counts once finished |
| I6 | The examiner sees the syllabus and objectives, never the lessons: its event stream carries only checkups' events and its own (`isExamEvent` in `src/db/events.ts`), and lesson widgets and assets refuse it (403) | `tests/e2e/m12-examiner.test.ts`: "the app draws the concepts; the examiner sees the syllabus and objectives, not the lessons, and must cover every drawn concept"; `tests/guard/tutor-examiner-apart.test.ts`: "the examiner gets no lesson from the event stream, a widget or an asset, and still hears about its own checkup" |
| I7 | The examiner writes only checkups, its runs, fixes to its own questions, and replies on its checkups | `tests/guard/permissions.test.ts`: "the examiner writes only checkups, its runs, fixes to its own questions, and replies on its checkups" |
| I8 | Only the builder claims and submits; only the tutor judges outcomes | `tests/guard/permissions.test.ts`: "only the builder claims and submits; only the tutor reviews builds and judges outcomes" |
| I9 | Agents can't grade themselves: widget-scored attempts stay out of the measures | `tests/e2e/r5-self-scored.test.ts`: "widget-scored attempts are left out of the predictions measure but still count for memory", "widget-scored attempts are left out of the experiment-arm measures" |
| I10 | The examiner's token lives apart from the tutor's | `tests/e2e/r5-agent-tokens.test.ts`: "the examiner's token goes to its own file, not beside the tutor's, and --as agent:examiner finds it" |
| I11 | `you` and agent tokens never share a client.json | `tests/e2e/r5-agent-tokens.test.ts`: "lectio login refuses an agent token into a client.json holding \"you\"" |
| I12 | Checkup answers never enter a concept's FSRS replay (stability, difficulty, reps, lapses, last review) or the retention, same-day accuracy, calibration, misconceptions, question-type and aim measures. By design they feed the subject's forgetting-rate fit (#9): finishing a checkup calls `refitMemory` (`maybeFinishQuiz` in `src/db/quizzes.ts`), and when k changes every concept in the subject gets a new due date (FSRS interval ÷ k), and recall now and `measures.predictions.fit` follow the new k | `tests/e2e/m12-examiner.test.ts`: "checkup answers leave memory, the existing measures and later reviews' gaps unchanged" (below the fit threshold, so k stays 1); `tests/unit/forgetting.test.ts`: "every counted review after the first, against the state before it; checkups against the reviews before them". No test finishes a checkup above `memory_fit_min_n`, so the refit and reschedule on finishing one is **unverified** (see Unverified) |
| I13 | A foreign Host, or a write with a foreign Origin, gets 403 before any route but "/" (the page bundle, no data) and the static files (`/fonts/*`, `/katex/*`, `/mermaid/*`; no data) | `tests/e2e/r2-host-origin.test.ts`: "a request for a foreign host is refused with 403, naming the host and allowed_hosts", "the refusal reaches every route, even ones that do not exist", "a POST with a foreign Origin is refused with 403". They request `/api/whoami`, `/api/events`, `/api/health`, an unknown path and `POST /api/session`. No test requests "/" or a static file with a foreign Host, so that those two are the only exceptions is **unenforced** |
| I14 | With no listen_host set, the server binds 127.0.0.1 only | `tests/e2e/r2-file-modes.test.ts`: "with no listen_host set, lectio serve listens on 127.0.0.1 only" |
| I15 | Data files are private, and serve tightens looser ones | `tests/e2e/r2-file-modes.test.ts`: "a new data directory, database, -wal and -shm are created private", "after lectio serve starts on a data dir with 0644 files, the dirs are 0700 and the files 0600" |
| I16 | A widget gets no origin, and its page can make no requests (`connect-src 'none'`, no outside scripts, images or forms). **It can still reach the network by navigating itself** (`location.href = …`), in the lesson's iframe too, and carry out in the URL whatever it holds (its own content, what the learner does in it). `networkReach` in `src/core/widget.ts` doesn't look for navigation, and only `widget check` calls it: it reports, the server refuses nothing | `tests/guard/widget-sandbox.test.ts`: "a widget is served only to someone signed in, under a sandbox that gives it no origin and no network" (reads the policy; no test navigates) |
| I17 | An existing database is backed up before it is migrated | `tests/e2e/pre-migration-backup.test.ts`: "an older database is backed up, at its old version, before it is migrated" |
| I18 | One backup a day, pruned to the newest | `tests/unit/service.test.ts`: "daily backups: one a day, pruned; assets are copied once" |
| I19 | Every example in `lectio agents` runs as documented | `tests/e2e/contract.test.ts`: "every example in the contract runs as documented", "the examiner's examples run as documented" |
| I20 | Exit codes: bad usage 2, not found 3, unreachable 4 | `tests/e2e/m1-lessons.test.ts`: "unknown commands and options exit 2", "not found is exit 3", "an unreachable server exits 4, a bad token 2" |
| I21 | Migrations are append-only; a shipped one is never edited | **unenforced:** a comment in `src/db/database.ts`; `check:migrations` needs your real backup, so it isn't in `bun run test` |
| I22 | Tests never touch the real data directory | **unenforced:** the preload `tests/setup.ts` points LECTIO_DIR at a temp dir; no test asserts it |
| I23 | `src/core/` is pure | **unenforced:** a convention in `PLAN.md`; candidate for an import check |
| I24 | The app's only model call is the chat, and only through `claude -p` with no tools: no model SDK, and no other code starts `claude` | `tests/guard/chat-model.test.ts`: "no model SDK is a dependency", "only src/server/chat.ts starts a process that mentions claude", "the chat runs claude with no tools, no MCP servers, no settings, no skills and no saved session". The second is a text search, so a spawn written another way would pass it |
| I25 | A database newer than the code is refused (exit 4) with the file and its -wal byte-for-byte unchanged; one exactly at the code's version opens | `tests/e2e/r16-newer-database-refused.test.ts`: "a database one version newer than this build is refused, byte-for-byte unchanged, naming both versions and the backup folder", "a newer database with un-checkpointed -wal frames is refused, the main file and the -wal both byte-for-byte unchanged", "the CLI and lectio serve refuse a newer database with exit 4, and the envelope with --json", "a database exactly at this build's version opens as before" |
| I26 | A daily backup more than 36 hours old (`BACKUP_STALE_MS`) is reported by `whoami` (`backup: {last, stale}`, behind the token like the rest of `/api/*`), by `/api/health` (`lastBackup`, `backupStale`, no token), by the banner on every page, and by `lectio service status` (a warning line and exit 1); labelled and pre-migration backups don't count as the daily one | `tests/e2e/r30-stale-backup.test.ts`: "the one constant is 36 hours", "whoami and health say the daily backup is stale past 36 hours, with its time, and not at 35", "a fresh pre-migration or labelled backup beside an old daily one is still stale", "with no daily backup at all, stale only once the server has been up that long", "backupStatus is exact at the edge: 36 hours is not stale, a second more is", "a server with no data folder says nothing about backups"; `tests/unit/service.test.ts`: "service status warns and exits 1 when the daily backup is stale, running or not", "service status exits 0 without a warning when the daily backup is fresh", "service status with no daily backup warns only when the database is itself more than 36 hours old"; `tests/browser/pages.pw.ts`: "a stale backup is said on every page, and only while it is stale" |
| I27 | The chat is refused on a checkup question, and on anything while a checkup is open; its model never reads a checkup (open or finished), an unanswered question, another subject, the playbook, a subject plan, or an experiment and its other arm | `tests/guard/chat-isolation.test.ts`: "the chat never reads a checkup, an unanswered question, the playbook, the subject plan, or an experiment", "a checkup question, open or finished, is refused, and so is everything while one is open", "only the learner writes a chat; the examiner reads none"; what it does read is a saved snapshot (`tests/e2e/m30-chat-context.test.ts`). Also `tests/e2e/m28-chat.test.ts`: "a checkup question is refused, and so is everything while a checkup is open", "a chat on a lesson runs claude with no tools in an empty folder, and keeps both sides". Only the learner chats; the examiner can't read a chat: "only the learner chats, and only when the chat is on" |
| I28 | A restore keeps every committed write of the db it replaces (those only in `-wal` too) in `lectio.db.before-restore`, or refuses with exit 4 leaving `lectio.db`, `-wal` and any earlier `before-restore` byte-for-byte unchanged | `tests/e2e/r38-restore-keeps-replaced.test.ts`: "rows committed but only in -wal are in lectio.db.before-restore after a restore", "a restore while another connection holds the write lock exits 4 and leaves lectio.db, -wal and before-restore byte-identical". A reader holding a snapshot (no write lock) is also refused, but after the checkpoint may have backfilled frames into `lectio.db` (same content, different bytes); no test covers that case |
| I29 | A revoked token stops working at once: its next API call gets 401; an agent can't revoke (exit 3); revoking `you` ends every browser session | `tests/e2e/r47-token-revoke.test.ts`: "a revoked agent token gets 401 on its next API call", "revoking you ends a browser session minted from a you token" |
| I30 | Sessions expire 30 days after they were made, however much they are used; the cookie's Max-Age matches | `tests/e2e/r47-token-revoke.test.ts`: "a session older than 30 days gets 401" |
| I31 | An open event stream re-checks its caller every `RECHECK_MS` (30 s, `src/server/server.ts`) and closes with `event: signed-out` when the caller no longer authenticates | `tests/e2e/r47-token-revoke.test.ts`: "an open event stream closes when its caller is revoked" |

## Decisions

The design record is `PLAN.md` (principles, data model, contract, milestones); it isn't repeated here.

- 2026-10-20 · Start from legenda's conventions; FSRS per concept via pinned `ts-fsrs` · `PLAN.md` §2, §7
- 2026-10-24 · An examiner the tutor doesn't control (M12) · learning measured by someone who didn't teach · 3ea89ee
- 2026-10-24 · Bind 127.0.0.1, Host/Origin check, private data files (R2) · LAN and DNS-rebinding exposure · 8b3c506
- 2026-10-28 · Widgets in a CSP sandbox (M21) · agent-written code must not reach the API or network · c63fd8b
- 2026-10-31 · Separate token files; the examiner's own; widget scores out of the measures (R5) · 13ed069, 70ae18b, 81ed277
- 2026-11-05 · A pre-migration backup and `check:migrations`; a real browser harness · migrations run on real data when a change lands · 1d26351, c0f154f
- 2026-11-13 · Refuse a database newer than the code (R16), copied from legenda and omnifactum · after a rollback, old code would run on a schema it doesn't know · dee45e8
- 2026-11-29 · Chats reach the tutor (M31): `chats_since_last_run`, a reply marked wrong is a `chat` flag, the `chats` measure beside the rest · the learner's own account of a confusion is the best evidence the tutor gets; `tests/e2e/m31-chat-tutor.test.ts` checks no other measure moves · `PLAN.md` §20
- 2026-11-29 · The learner's chat (M28): the first model call in the app, through local `claude -p` on the learner's subscription · one-shot asks answered on the next run were too slow for "I don't get this"; no API key, nothing to act with · `PLAN.md` §20
- 2026-11-26 · A stopped daily backup is said by `whoami`, `/api/health`, a banner and `service status` (R30), copied from legenda · a failed backup only logged, and the folder still looked full; lectio's health route already answers without a token, so it carries the time and the flag too · fe33ec2
- 2026-12-06 · Fit the memory formula's forgetting rate per subject (#9, lectio proposal): one scale k per subject, fitted from delayed reviews and finished checkups' first tries, 1 below `memory_fit_min_n`; checkups now feed memory scheduling through k · FSRS's default parameters overestimated this learner's recall, so reviews came late · e7ef8fd (its commit message is the record; `PLAN.md` §7 still says FSRS defaults)
- 2026-12-14 · Revoke by actor, not by token value; tokens stay plain at rest for now (R47), as legenda (af70eee) · a leaked agent token needed a hand-run `sqlite3 DELETE`, and a session outlived its token by up to a year; per-actor revoke needs no token in hand and no migration. Hashing tokens at rest is deferred: it needs a migration and changes the `token` output contract · copied from legenda's R47
- 2026-12-19 · realdiff (your-data-both-builds M1): base and head on copies of the newest daily backup, reads and pages compared, counts only in the summary; every side under a deny-by-default Seatbelt profile · every check ran on seeded data, and real lessons found what invented ones didn't · `~/workspace/ideas/plans/your-data-both-builds.md`

## Family

Follows legenda's map except (shared design: `~/workspace/architect/FAMILY.md`):

- Three skills with distinct roles and tokens (tutor, examiner, builder; `src/core/permissions.ts`); the examiner never sees the lessons, the tutor never an open checkup (I5, I6).
- lectio improves itself: proposals filed by the tutor, approved by you, built by `lectio-build`, judged by the tutor after they ship.
- Agent-written widgets run in a sandbox; FSRS memory per concept; no polled sources.
- Migrations get a pre-migration backup and a check on your real backup.
- A Playwright browser harness (`tests/browser/`) on top of the shared test layout.

## How to verify a change

Rung 3 on the verifiability ladder (`~/workspace/architect/VISION.md`), re-checked at `fdbba03`.
Rung 2: `tests/browser/instance.ts` starts a real server on a free port against a temp database
with seeded data (`tests/browser/seeds.ts`), and Playwright drives it in WebKit and Chromium at
phone, tablet and desktop sizes. Rung 3 for screens: the same run writes every page at every
size to .playwright/gallery/ (gitignored, made by the run) and compares five pages to saved pictures in
`tests/browser/looks/`. Not rung 4: the builder attaches pictures by hand, and nothing produces
CLI transcripts as evidence.

```bash
bun install --frozen-lockfile
bun run test               # typecheck + bun test + Playwright
bun run check:migrations   # a change with a migration: runs it on a copy of your newest backup
bun run realdiff <base-checkout> <head-checkout> <out>   # which reads and pages differ on a copy of your newest backup
bun run realdiff:history -- --since <date> <out>          # the same, per commit landed on main since the date
```

## Unverified

- The user's running instance: listen_host, allowed_hosts, port, and how the three skills' otto runs are set up.
- The skills' behaviour in real otto runs (`bun run test:live` exists but spends a real tutor; not run here).
- `check:migrations` and `test:real` against real data (they read ~/.lectio; not run here).
- `realdiff` and `realdiff:history` against real data: proven only on a stand-in backup (a seeded instance); the real run reads ~/.lectio's backups and is the user's to run.
- That examiner.json is always created 0600 (written with mode 0600; not in the tightened set).
- That finishing a checkup refits k and reschedules the subject's concepts: `tests/e2e/m12-examiner.test.ts` (I12) answers one daily question and three checkup questions, far below `memory_fit_min_n` (30), so k stays 1 and nothing is rescheduled; `tests/e2e/p9-fitted-forgetting.test.ts` fits from reviews and calls `ensureMemoryFits` directly, never through a finished checkup or `startServer`. Read, not run.
