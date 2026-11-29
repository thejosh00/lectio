import {addSeconds, chatDetail, listChats, openChat, reactTo, resolveChat} from '../../db/chats.ts';
import {preflight, sendMessage, streamMessage} from '../chat.ts';
import {q, str, type ApiRequest, type Route} from '../http.ts';
import type {Ctx} from '../../db/context.ts';

/** A browser asks for the reply as it streams (`accept: text/event-stream`); the CLI waits for it whole. */
const wantsStream = (req: ApiRequest) => (req.request.headers.get('accept') ?? '').includes('text/event-stream');

async function send(ctx: Ctx, req: ApiRequest, chatRef: string) {
  const chat = resolveChat(ctx, chatRef);
  const text = str(req.body, 'text');
  if (wantsStream(req)) return streamMessage(ctx, chat, {text, request: req.request});
  const {reply} = await sendMessage(ctx, chat, {text, signal: req.request.signal});
  return {reply, chat: chatDetail(ctx, chat)};
}

// M28: the learner's chat. Only the learner writes; the tutor and the builder may read
// transcripts, the examiner never (it reads only its own routes).
export const chatRoutes: Route[] = [
  {
    method: 'POST',
    path: '/api/chats',
    allow: ['learner'],
    what: 'starting a chat',
    handler: async (ctx, req) => {
      // A first message that would be refused leaves no empty chat behind.
      if (str(req.body, 'text') !== undefined) preflight(ctx, str(req.body, 'text'));
      const chat = ctx.write(() => openChat(ctx, {target: str(req.body, 'target'), ref: str(req.body, 'ref')}));
      // With a first message, the reply comes in the same call.
      if (str(req.body, 'text') !== undefined) return send(ctx, req, chat.id);
      return {chat: chatDetail(ctx, chat)};
    },
  },
  {
    method: 'POST',
    path: '/api/chats/:ref/messages',
    allow: ['learner'],
    what: 'chatting',
    handler: (ctx, req) => send(ctx, req, req.params['ref']!),
  },
  {
    method: 'POST',
    path: '/api/chats/:ref/messages/:seq/react',
    allow: ['learner'],
    what: 'reacting to a chat reply',
    handler: (ctx, req) => ctx.write(() => ({message: reactTo(ctx, resolveChat(ctx, req.params['ref']), Number(req.params['seq']), str(req.body, 'kind'))})),
  },
  {
    method: 'POST',
    path: '/api/chats/:ref/seen',
    allow: ['learner'],
    what: 'recording time in the chat',
    handler: (ctx, req) => ctx.write(() => ({seconds: addSeconds(ctx, resolveChat(ctx, req.params['ref']), req.body['seconds'])})),
  },
  {
    method: 'GET',
    path: '/api/chats',
    handler: (ctx, req) => ({chats: listChats(ctx, {lesson: q(req, 'lesson'), question: q(req, 'question'), attempt: q(req, 'attempt')})}),
  },
  {
    method: 'GET',
    path: '/api/chats/:ref',
    handler: (ctx, req) => ({chat: chatDetail(ctx, resolveChat(ctx, req.params['ref']))}),
  },
];
