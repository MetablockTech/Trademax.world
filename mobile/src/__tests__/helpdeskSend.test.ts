/**
 * Every helpdesk message was refused with "Message is empty".
 *
 * The client posted `{ body: '…' }`. `chatController` reads `req.body.text`,
 * and `chatService.sendMessage` trims that and refuses when nothing is left.
 * So the text arrived, was ignored, and the server correctly reported that it
 * had received no message.
 *
 * The name came from the app's own `ChatMessage.body` rather than from the
 * API — and `body` also means "the request body", which is how the two got
 * confused. The parameter is called `text` now for the same reason.
 *
 * This is a CONTRACT test: it checks the client's payload against the
 * SERVER'S OWN SOURCE, because a mismatch between two repositories is
 * precisely what neither side's unit tests can see.
 */
import fs from 'fs';
import path from 'path';

import { helpdeskApi } from '@/api/account.extra.api';
import * as client from '@/api/client';

const BACKEND = path.join(__dirname, '../../../backend/src');
const readBackend = (p: string): string => fs.readFileSync(path.join(BACKEND, p), 'utf8');

afterEach(() => {
  jest.restoreAllMocks();
});

describe('sending a helpdesk message', () => {
  it('posts the text under the field the server reads', async () => {
    const post = jest.spyOn(client, 'post').mockResolvedValue(undefined as never);

    await helpdeskApi.send('conv1', 'hello support');

    expect(post).toHaveBeenCalledTimes(1);
    const [url, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toContain('/conversations/conv1/messages');
    expect(payload).toEqual({ text: 'hello support' });
  });

  it('does NOT post it as `body` — the name that broke it', async () => {
    const post = jest.spyOn(client, 'post').mockResolvedValue(undefined as never);
    await helpdeskApi.send('conv1', 'hello');
    const [, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload).not.toHaveProperty('body');
  });

  it('escapes the conversation id into the path', async () => {
    const post = jest.spyOn(client, 'post').mockResolvedValue(undefined as never);
    await helpdeskApi.send('a/b?c', 'hi');
    const [url] = post.mock.calls[0] as [string];
    expect(url).toContain(encodeURIComponent('a/b?c'));
  });
});

describe('the contract with the server', () => {
  it('the controller still reads `text` off the request body', () => {
    // If this ever moves, the client above is wrong again — and the failure
    // will once more look like an empty message rather than a field mismatch.
    const src = readBackend('controllers/chatController.js');
    expect(src).toContain('text: req.body.text');
  });

  it('the service refuses an empty message, which is why the name matters', () => {
    const src = readBackend('services/chatService.js');
    expect(src).toContain("const cleanText = String(text || '').trim();");
    expect(src).toContain("throw new AppError('Message is empty', 400)");
  });

  it('the server sends `text` back, which the reader already handled', () => {
    // The READ path was never broken: adaptMessage falls back to raw.text.
    // Pinned so a future edit does not "tidy" that fallback away.
    const src = readBackend('services/chatService.js');
    expect(src).toContain('text: m.text,');

    const adapter = fs.readFileSync(
      path.join(__dirname, '../api/account.extra.api.ts'),
      'utf8',
    );
    expect(adapter).toContain('str(raw.text)');
  });
});
