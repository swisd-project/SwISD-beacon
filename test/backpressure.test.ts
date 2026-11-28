import { test } from 'node:test';
import assert from 'node:assert/strict';
import { messageStreamToDuplex, readHandshake, logHandlerFailure } from '../src/libp2p.js';

interface FakeMessageStream {
  onDrain(): Promise<void>;
  send(chunk: Uint8Array): boolean;
  close(): Promise<void>;
  abort(reason?: Error): void;
  [Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array>;
}

test('messageStreamToDuplex readable is pull-based: transport is not read until consumer asks', async () => {
  let reads = 0;
  const chunk = new Uint8Array([1]);
  const fake = {
    async *[Symbol.asyncIterator]() {
      while (true) {
        reads += 1;
        yield chunk;
      }
    },
    send: () => true,
    onDrain: async () => {},
    close: async () => {},
    abort: () => {},
  } as unknown as FakeMessageStream;

  const duplex = messageStreamToDuplex(fake as never);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(reads, 0, 'transport must not be read before the consumer pulls');

  const reader = duplex.readable.getReader();
  const first = await reader.read();
  assert.deepEqual(first.value, chunk);
  assert.equal(reads >= 1, true);
  reader.releaseLock();
  duplex.writable.abort?.(new Error('test done'));
});

test('readable applies bounded queue: slow consumer bounds transport reads (backpressure)', async () => {
  let reads = 0;
  const chunk = new Uint8Array([1]);
  let draining = true;
  const fake = {
    async *[Symbol.asyncIterator]() {
      while (draining) {
        reads += 1;
        yield chunk;
      }
    },
    send: () => true,
    onDrain: async () => {},
    close: async () => {},
    abort: () => { draining = false; },
  } as unknown as FakeMessageStream;

  const duplex = messageStreamToDuplex(fake as never);
  const reader = duplex.readable.getReader();
  for (let i = 0; i < 5; i++) await reader.read();
  const readsAtPause = reads;
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(reads - readsAtPause <= 2, `transport kept reading while consumer paused: ${reads - readsAtPause}`);
  duplex.writable.abort?.(new Error('test done'));
});

test('rest stream is pull-based: no speculative reads after the handshake line', async () => {
  const encoder = new TextEncoder();
  const line = encoder.encode(JSON.stringify({ swarmId: '0x' + 'a'.repeat(64), peerId: 'p', target: 't' }) + '\n');
  let pushed = 0;
  const source = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(line); },
    pull(c) { pushed += 1; c.enqueue(new Uint8Array([9])); },
  });
  const { rest } = await readHandshake(source);
  const pushedAfterHandshake = pushed;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushed, pushedAfterHandshake, 'rest stream read ahead of consumer demand');
  const reader = rest.getReader();
  const first = await reader.read();
  assert.deepEqual(first.value, new Uint8Array([9]));
});

test('logHandlerFailure emits fixed string + hash only — no attacker-controlled bytes', () => {
  const secret = 'DROP TABLE; ../../../etc/passwd leak-marker-xyz';
  const captured: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => { captured.push(String(args.join(' '))); };
  try {
    logHandlerFailure(new Error(secret));
    logHandlerFailure('raw string failure');
  } finally {
    console.error = orig;
  }
  assert.equal(captured.length, 2);
  for (const line of captured) {
    assert.ok(line.startsWith('[beacon] handler failed:'), `unexpected prefix: ${line}`);
    assert.ok(!line.includes(secret), 'raw error text leaked into the log');
    assert.ok(!line.includes('leak-marker'), 'raw error text leaked into the log');
    assert.match(line, /sha256:[0-9a-f]{12}/);
    // first line carries the Error name, second falls back to 'Error'
    assert.ok(captured[0].includes('Error'), 'error name missing');
  }
});
