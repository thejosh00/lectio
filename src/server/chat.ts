/**
 * The one place lectio runs a model (M28, PLAN.md §20): a turn of the learner's chat.
 *
 * Each turn starts `claude -p` on the learner's own subscription, sends the whole prompt on stdin
 * (`src/db/chats.ts` builds it), and reads the reply as it streams. The model gets nothing to act
 * with: no tools, no MCP servers, no settings or skills, no session saved, an empty working
 * folder, and no lectio token. All it can do is produce text, which the server writes into the
 * transcript. The database is the only record of a chat, so there is no `--resume`.
 *
 * One turn runs at a time per instance, and a turn ends at the timeout or as soon as whoever
 * asked goes away.
 */
import {existsSync, mkdirSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type {Database} from 'bun:sqlite';
import {AppError, EXIT_UNAVAILABLE, EXIT_USAGE} from '../core/errors.ts';
import {addMessage, checkMessage, chatDetail, promptFor, refuseWhileCheckupOpen, requireChatOn, type Chat, type ChatMessage} from '../db/chats.ts';
import type {Ctx} from '../db/context.ts';
import {PRIVATE_DIR} from '../db/fileModes.ts';
import {getSetting} from '../db/settings.ts';
import systemPrompt from '../chat/prompt.md' with {type: 'text'};

/** How long one turn may take before it is stopped. Tests shorten it. */
export const chatLimits = {turnMs: 120_000, keepaliveMs: 10_000};

/** Every argument but the model's name. Exported so the guard test can hold it to "no tools". */
export function claudeArgs(model: string): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools',
    '',
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--model',
    model,
    '--system-prompt',
    systemPrompt,
  ];
}

/** The `claude` to run: the setting, else on PATH, else where its installer puts it. */
export function findClaude(db: Database): string | undefined {
  const set = getSetting(db, 'claude_path');
  if (set !== undefined) return existsSync(set) ? set : undefined;
  const candidates = [Bun.which('claude'), join(homedir(), '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  return candidates.find((path): path is string => path !== null && path !== undefined && existsSync(path));
}

/** An empty folder for the model to run in, so no CLAUDE.md or project settings are found. */
function workDir(ctx: Ctx): string {
  const dir = join(ctx.dataDir ?? tmpdir(), ctx.dataDir === undefined ? 'lectio-chat' : 'chat');
  mkdirSync(dir, {recursive: true, mode: PRIVATE_DIR});
  return dir;
}

/** The server's environment, less lectio's own secrets, with `claude`'s folder on PATH. */
function childEnv(claude: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('LECTIO_')) env[key] = value;
  env['PATH'] = [dirname(claude), env['PATH'] ?? '/usr/bin:/bin'].join(':');
  return env;
}

export interface TurnResult {
  text: string;
  error: string | null;
  seconds: number;
}

/** Plain words for what went wrong, naming what to fix where it can. */
function explain(raw: string): string {
  const text = raw.trim().slice(-600);
  if (/log ?in|logged in|sign ?in|auth|401|credential|oauth|token/i.test(text)) {
    return `claude couldn't sign in from lectio's server (${text}). Run "claude" once in a terminal on this Mac to sign in, then try again.`;
  }
  if (/rate|limit|429|overloaded|529/i.test(text)) return `the model is busy or your usage limit is reached (${text}). Try again later.`;
  return text === '' ? 'claude stopped without saying why' : `claude failed: ${text}`;
}

/** Run one turn. `onText` gets the reply as it arrives. Never throws: failures come back in `error`. */
export async function runTurn(options: {claude: string; model: string; cwd: string; prompt: string; signal: AbortSignal; onText: (delta: string) => void}): Promise<TurnResult> {
  const started = performance.now();
  const seconds = () => Math.round((performance.now() - started) / 100) / 10;
  let proc: ReturnType<typeof Bun.spawn<'pipe', 'pipe', 'pipe'>>;
  try {
    proc = Bun.spawn([options.claude, ...claudeArgs(options.model)], {cwd: options.cwd, env: childEnv(options.claude), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe'});
  } catch (error) {
    return {text: '', error: `couldn't start claude at ${options.claude}: ${error instanceof Error ? error.message : String(error)}`, seconds: seconds()};
  }
  let stopped: string | null = null;
  const reader = proc.stdout.getReader();
  const stop = (why: string) => {
    stopped ??= why;
    proc.kill();
    // Whatever it started may still hold its output open; stop reading rather than wait for it.
    reader.cancel().catch(() => {});
    setTimeout(() => proc.kill('SIGKILL'), 2000).unref();
  };
  const timer = setTimeout(() => stop(`no reply within ${Math.round(chatLimits.turnMs / 1000)} s; it was stopped`), chatLimits.turnMs);
  const onAbort = () => stop('stopped: the page went away');
  if (options.signal.aborted) onAbort();
  options.signal.addEventListener('abort', onAbort);

  let streamed = '';
  let final: string | null = null;
  let failure: string | null = null;
  const stderr = new Response(proc.stderr).text();
  try {
    proc.stdin.write(options.prompt);
    await proc.stdin.end();
  } catch {
    // It exited before reading; its stderr says why.
  }
  const decoder = new TextDecoder();
  let pending = '';
  const line = (text: string) => {
    if (text.trim() === '') return;
    let event: any;
    try {
      event = JSON.parse(text);
    } catch {
      return;
    }
    if (event?.type === 'stream_event' && event.event?.type === 'content_block_delta' && event.event.delta?.type === 'text_delta') {
      const delta = String(event.event.delta.text ?? '');
      streamed += delta;
      if (delta !== '') options.onText(delta);
    } else if (event?.type === 'result') {
      if (event.is_error === true || (event.subtype !== undefined && event.subtype !== 'success')) failure = String(event.result ?? event.error ?? event.subtype ?? 'error');
      else if (typeof event.result === 'string') final = event.result;
    }
  };
  try {
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      pending += decoder.decode(read.value, {stream: true});
      let at: number;
      while ((at = pending.indexOf('\n')) >= 0) {
        line(pending.slice(0, at));
        pending = pending.slice(at + 1);
      }
    }
    line(pending);
  } catch {
    // Killed mid-read; `stopped` says why.
  }
  const code = await proc.exited;
  clearTimeout(timer);
  options.signal.removeEventListener('abort', onAbort);
  const text = (final ?? streamed).trim();
  if (stopped !== null) return {text: streamed.trim(), error: stopped, seconds: seconds()};
  if (failure !== null) return {text, error: explain(failure), seconds: seconds()};
  if (code !== 0 || text === '') return {text, error: explain(await stderr), seconds: seconds()};
  return {text, error: null, seconds: seconds()};
}

// --- a turn, as the API takes it -------------------------------------------------------------

const busy = new WeakSet<Database>();

export interface SendResult {
  learner: ChatMessage;
  reply: ChatMessage;
}

/** What is refused before anything is written or started, so a refusal is an ordinary error envelope. */
export function preflight(ctx: Ctx, text: string | undefined): {claude: string; text: string} {
  requireChatOn(ctx);
  refuseWhileCheckupOpen(ctx);
  const clean = checkMessage(text);
  const claude = findClaude(ctx.db);
  if (claude === undefined) {
    const set = getSetting(ctx.db, 'claude_path');
    throw new AppError(set === undefined ? 'claude was not found on the server: install Claude Code, or "lectio settings set claude_path <path>"' : `claude_path is ${set}, and nothing is there`, EXIT_UNAVAILABLE, {}, 503);
  }
  if (busy.has(ctx.db)) throw new AppError('still answering the last message; wait for it to finish', EXIT_USAGE, {}, 409);
  return {claude, text: clean};
}

/** The learner's message, and the model's reply. */
export async function sendMessage(ctx: Ctx, chat: Chat, input: {text: string | undefined; signal: AbortSignal; onText?: (delta: string) => void; onStart?: (learner: ChatMessage) => void}): Promise<SendResult> {
  const {claude, text} = preflight(ctx, input.text);
  busy.add(ctx.db);
  try {
    const prompt = promptFor(ctx, chat, text);
    const learner = ctx.write(() => addMessage(ctx, chat, {role: 'learner', text}));
    input.onStart?.(learner);
    const model = getSetting(ctx.db, 'chat_model') ?? 'sonnet';
    const result = await runTurn({claude, model, cwd: workDir(ctx), prompt, signal: input.signal, onText: input.onText ?? (() => {})});
    const reply = ctx.write(() => addMessage(ctx, chat, {role: 'tutor', text: result.text, model, seconds: result.seconds, error: result.error}));
    return {learner, reply};
  } finally {
    busy.delete(ctx.db);
  }
}

/**
 * The reply as server-sent events on the POST's own response (not the shared event stream):
 * `start` with the learner's message, `delta` with each piece of text, then `done` with the saved
 * reply (which may carry an `error`). A comment line keeps the connection alive while it thinks.
 */
export async function streamMessage(ctx: Ctx, chat: Chat, input: {text: string | undefined; request: Request}): Promise<Response> {
  // Refusals first, as JSON, before the stream starts.
  preflight(ctx, input.text);

  const encoder = new TextEncoder();
  const abort = new AbortController();
  input.request.signal.addEventListener('abort', () => abort.abort());
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (event: string, data: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          open = false;
        }
      };
      const keepalive = setInterval(() => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(': thinking\n\n'));
        } catch {
          open = false;
        }
      }, chatLimits.keepaliveMs);
      sendMessage(ctx, chat, {text: input.text, signal: abort.signal, onStart: learner => send('start', {chat: chat.id, message: learner}), onText: text => send('delta', {text})})
        .then(result => send('done', {message: result.reply, chat: chatDetail(ctx, chat)}))
        .catch(error => send('error', {error: error instanceof Error ? error.message : String(error)}))
        .finally(() => {
          clearInterval(keepalive);
          if (open) controller.close();
          open = false;
        });
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, {headers: {'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no'}});
}
