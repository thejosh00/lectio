/**
 * The chat (M29, PLAN.md §20): a button that appears where there is something to talk about (a
 * lesson, or a question once it's answered), and the panel it opens. On a phone the panel is a
 * full-height sheet; wider, it sits at the side of the page.
 *
 * The reply streams in as the model writes it. The panel continues the latest chat on what's on
 * screen, keeps earlier ones a tap away, and reports the time it was open, apart from the lesson's.
 * Wider than a phone, its left edge drags to make it wider or narrower, and it keeps that width.
 */
import {useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent} from 'react';
import {ApiError, enc, get, post, streamChat, type ChatAbout, type ChatDetail, type ChatMessage} from './api.ts';
import {Markdown} from './markdown.tsx';

/** A speech bubble with a question mark, in the current text colour. */
export function ChatIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden width={20} height={20}>
      <path d="M4.5 5.5h15v10.5h-8.5l-4.5 3.5v-3.5h-2z" />
      <path d="M10.2 9.3a1.9 1.9 0 1 1 2.6 1.7c-.5.2-.8.6-.8 1.1v.3M12 14.2v.1" />
    </svg>
  );
}

/** The button: in the top bar from tablet width, floating above the tab bar on a phone. */
export function ChatButton({about, onOpen, placement}: {about: ChatAbout | null; onOpen: () => void; placement: 'top' | 'float'}) {
  if (about === null) return null;
  return (
    <button type="button" className={`chat-button chat-button-${placement}`} onClick={onOpen} aria-label={`Ask about: ${about.about}`}>
      <ChatIcon />
      <span>Ask</span>
    </button>
  );
}

const listPath = (about: ChatAbout) => `/api/chats?${about.target === 'lesson' ? 'lesson' : 'attempt'}=${enc(about.ref)}`;

/** Seconds the panel is open and the page visible. */
function useOpenSeconds(): () => number {
  const counted = useRef(0);
  const since = useRef<number | null>(document.visibilityState === 'visible' ? performance.now() : null);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && since.current !== null) {
        counted.current += performance.now() - since.current;
        since.current = null;
      } else if (document.visibilityState === 'visible' && since.current === null) since.current = performance.now();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  // Each call takes what has built up since the last.
  return () => {
    const now = performance.now();
    const total = counted.current + (since.current === null ? 0 : now - since.current);
    counted.current = 0;
    if (since.current !== null) since.current = now;
    return Math.round(total / 100) / 10;
  };
}

const WIDTH_KEY = 'lectio.chat.width';
const MIN_WIDTH = 340;
/** The widest the panel goes, leaving some of the page in sight. The stylesheet holds it to the same. */
const maxWidth = () => Math.max(MIN_WIDTH, window.innerWidth - 120);
const clampWidth = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN_WIDTH, w)));

function savedWidth(): number | null {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function saveWidth(width: number | null) {
  try {
    if (width === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(width));
  } catch {
    // Private windows may refuse; the width just isn't remembered.
  }
}

/** The panel's width, chosen by dragging its edge or with the arrow keys; null is the default. */
function useChatWidth() {
  const [width, setWidth] = useState<number | null>(savedWidth);
  // A drag that ends over the page behind must not count as a click there, which would close the panel.
  const justDragged = useRef(false);
  const set = (w: number | null) => {
    const next = w === null ? null : clampWidth(w);
    setWidth(next);
    saveWidth(next);
  };
  const handle = {
    role: 'separator',
    'aria-orientation': 'vertical' as const,
    'aria-label': 'Resize the chat',
    'aria-valuemin': MIN_WIDTH,
    'aria-valuemax': maxWidth(),
    'aria-valuenow': width ?? 440,
    tabIndex: 0,
    title: 'Drag to resize; double-click for the usual width',
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      document.body.classList.add('chat-resizing');
      const move = (m: PointerEvent) => setWidth(clampWidth(window.innerWidth - m.clientX));
      const up = (u: PointerEvent) => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        document.body.classList.remove('chat-resizing');
        set(window.innerWidth - u.clientX);
        justDragged.current = true;
        setTimeout(() => (justDragged.current = false), 0);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    },
    onDoubleClick: () => set(null),
    onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 120 : 40;
      const now = width ?? 440;
      if (e.key === 'ArrowLeft') set(now + step);
      else if (e.key === 'ArrowRight') set(now - step);
      else if (e.key === 'Home') set(null);
      else return;
      e.preventDefault();
    },
  };
  return {width, handle, justDragged};
}

function Reply({message, chatId, onChange}: {message: ChatMessage; chatId: string; onChange: (m: ChatMessage) => void}) {
  const react = async (kind: 'helpful' | 'wrong') => {
    const next = message.reaction === kind ? 'none' : kind;
    try {
      const result = await post<{message: ChatMessage}>(`/api/chats/${enc(chatId)}/messages/${message.seq}/react`, {kind: next});
      onChange(result.message);
    } catch {
      // A missed tap is harmless; the chips show what was saved.
    }
  };
  return (
    <div className="chat-msg chat-tutor">
      {message.text !== '' && <Markdown text={message.text} />}
      {message.error !== null && <p className="chat-error">{message.text === '' ? 'No reply: ' : 'The reply stopped: '}{message.error}</p>}
      {message.text !== '' && (
        <div className="chat-reactions">
          {(['helpful', 'wrong'] as const).map(kind => (
            <button key={kind} type="button" className={`chip small ${message.reaction === kind ? 'on' : ''}`} aria-pressed={message.reaction === kind} onClick={() => void react(kind)}>
              {kind === 'helpful' ? 'Helpful' : 'Wrong'}
            </button>
          ))}
        </div>
      )}
      {message.flag !== null &&
        (message.flag.reply === null ? (
          <p className="small-text muted chat-flag">Sent to your tutor to check; its answer shows here.</p>
        ) : (
          <div className="reply chat-flag">
            <div className="from">{message.flag.resolved === 'disagreed' ? 'Your tutor thinks this reply was right' : 'Your tutor, correcting this reply'}</div>
            <Markdown text={message.flag.reply} />
          </div>
        ))}
    </div>
  );
}

export function ChatPanel({about, onClose}: {about: ChatAbout; onClose: () => void}) {
  const [chats, setChats] = useState<ChatDetail[] | undefined>(undefined);
  const [current, setCurrent] = useState<ChatDetail | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [mine, setMine] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const openSeconds = useOpenSeconds();
  const {width, handle, justDragged} = useChatWidth();
  const currentId = useRef<string | null>(null);
  currentId.current = current?.id ?? null;

  const load = useCallback(async () => {
    try {
      const {chats: found} = await get<{chats: ChatDetail[]}>(listPath(about));
      setChats(found);
      return found;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setChats([]);
      return [];
    }
  }, [about.target, about.ref]);

  // Continue the latest chat on this.
  useEffect(() => {
    void load().then(found => setCurrent(found[0] ?? null));
    input.current?.focus();
  }, [load]);

  // Report time open, now and then and on the way out.
  useEffect(() => {
    const report = () => {
      const seconds = openSeconds();
      if (currentId.current !== null && seconds >= 1) void post(`/api/chats/${enc(currentId.current)}/seen`, {seconds}).catch(() => undefined);
    };
    const timer = setInterval(report, 30_000);
    return () => {
      clearInterval(timer);
      report();
    };
  }, []);

  // The page behind stays put while the panel is open.
  useEffect(() => {
    document.body.classList.add('chat-is-open');
    return () => document.body.classList.remove('chat-is-open');
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    end.current?.scrollIntoView({block: 'end'});
  }, [current?.messages.length, streaming, mine]);

  const send = async () => {
    const text = draft.trim();
    if (text === '' || sending) return;
    setSending(true);
    setError(undefined);
    setMine(text);
    setStreaming('');
    setDraft('');
    let started: string | null = current?.id ?? null;
    try {
      const path = current === null ? '/api/chats' : `/api/chats/${enc(current.id)}/messages`;
      const body = current === null ? {target: about.target, ref: about.ref, text} : {text};
      await streamChat(path, body, {
        onStart: chat => {
          started = chat;
        },
        onDelta: delta => setStreaming(s => (s ?? '') + delta),
        onDone: chat => {
          setCurrent(chat);
          setMine(null);
          setStreaming(null);
        },
      });
      void load();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
      // A refusal saved nothing: give the words back.
      if (e instanceof ApiError && e.status !== 500) setDraft(text);
      setMine(null);
      setStreaming(null);
      void load().then(found => setCurrent(c => found.find(f => f.id === started) ?? c));
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };

  const earlier = (chats ?? []).filter(c => c.id !== current?.id && c.messages.length > 0);
  const messages = current?.messages ?? [];
  return (
    <div className="chat-layer" onClick={e => e.target === e.currentTarget && !justDragged.current && onClose()}>
      <section className="chat-panel" role="dialog" aria-modal="true" aria-label="Ask your tutor" style={width === null ? undefined : ({'--chat-width': `${width}px`} as CSSProperties)}>
        <div className="chat-resize" {...handle} />
        <header className="chat-head">
          <div className="chat-about">
            <div className="kicker-line">Ask your tutor</div>
            <div className="chat-about-text">
              About: <Markdown text={about.about} inline />
            </div>
          </div>
          {current !== null && (
            <button type="button" className="small ghost" onClick={() => setCurrent(null)} disabled={sending}>
              New chat
            </button>
          )}
          <button type="button" className="chat-close ghost" onClick={onClose} aria-label="Close the chat">
            ✕
          </button>
        </header>
        <div className="chat-body">
          {earlier.length > 0 && (
            <details className="chat-earlier">
              <summary className="small-text muted">
                Earlier chats on this ({earlier.length})
              </summary>
              {earlier.map(c => (
                <button key={c.id} type="button" className="chat-earlier-item" onClick={() => setCurrent(c)}>
                  {c.messages[0]?.text ?? ''}
                </button>
              ))}
            </details>
          )}
          {chats !== undefined && messages.length === 0 && mine === null && (
            <p className="small-text muted chat-empty">Ask about anything here you'd like explained another way. Your tutor may ask you a question back: trying it is how it finds the part that's missing.</p>
          )}
          {messages.map(m =>
            m.role === 'learner' ? (
              <div key={m.seq} className="chat-msg chat-learner">
                {m.text}
              </div>
            ) : (
              <Reply key={m.seq} message={m} chatId={current!.id} onChange={next => setCurrent(c => (c === null ? c : {...c, messages: c.messages.map(x => (x.seq === next.seq ? next : x))}))} />
            ),
          )}
          {mine !== null && <div className="chat-msg chat-learner">{mine}</div>}
          {streaming !== null && (
            <div className="chat-msg chat-tutor" aria-live="polite">
              {streaming === '' ? <p className="small-text muted chat-thinking">Thinking…</p> : <Markdown text={streaming} />}
            </div>
          )}
          {error !== undefined && (
            <p className="chat-error" role="alert">
              {error}
            </p>
          )}
          <div ref={end} />
        </div>
        <form
          className="chat-compose"
          onSubmit={e => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            ref={input}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(hover: hover)').matches) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="What would you like explained?"
            aria-label="Your question"
          />
          <button type="submit" className="primary" disabled={sending || draft.trim() === ''}>
            {sending ? '…' : 'Send'}
          </button>
        </form>
      </section>
    </div>
  );
}
