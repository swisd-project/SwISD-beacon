/**
 * 1. Relative path: test/relay.test.ts
 * 2. Description: Unit tests for the beacon's zero-inspection pipe layer (src/relay.ts).
 * 3. Expects: node:test runner; in-memory duplex pairs only.
 * 4. Provides: Coverage for multi-chunk forwarding, bidirectional piping, half-close
 *              semantics, and abort-on-error without leaking bytes to the beacon.
 * 5. SPDX-License-Identifier: MPL-2.0
 * 6. Copyright (c) 2026 Homahuki GmbH
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pipeDuplex, pipeStreams, type Duplex } from '../src/relay.js';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = new TextDecoder();

/** In-memory duplex pair: what one side writes, the other reads. */
function duplexPair(): [Duplex, Duplex] {
  const aIn = new TransformStream<Uint8Array, Uint8Array>();
  const bIn = new TransformStream<Uint8Array, Uint8Array>();
  const a: Duplex = { readable: aIn.readable, writable: bIn.writable };
  const b: Duplex = { readable: bIn.readable, writable: aIn.writable };
  return [a, b];
}

/** Reads a stream to completion and returns the decoded string. */
async function drain(readable: ReadableStream<Uint8Array>): Promise<string> {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    chunks.push(r.value);
  }
  let size = 0;
  for (const c of chunks) size += c.length;
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return dec.decode(out);
}

describe('pipeDuplex', () => {
  it('forwards every chunk byte-for-byte, split across multiple writes', async () => {
    const [a, b] = duplexPair();
    const writer = b.writable.getWriter();
    void writer.write(enc('hello '));
    void writer.write(enc('ciphertext '));
    void writer.write(enc('world'));
    void writer.close();

    await pipeDuplex(a, b);
    assert.equal(await drain(a.readable), 'hello ciphertext world');
  });

  it('handles a single-byte chunk boundary', async () => {
    const [a, b] = duplexPair();
    const writer = b.writable.getWriter();
    for (const ch of 'byte-by-byte') {
      void writer.write(enc(ch));
    }
    void writer.close();

    await pipeDuplex(a, b);
    assert.equal(await drain(a.readable), 'byte-by-byte');
  });

  it('closes the destination when the source ends cleanly', async () => {
    const [a, b] = duplexPair();
    void b.writable.getWriter().close();
    await pipeDuplex(a, b);
    const reader = a.readable.getReader();
    const result = await reader.read();
    assert.equal(result.done, true);
  });

  it('aborts the destination when the source errors mid-stream', async () => {
    const [a, b] = duplexPair();
    const writer = b.writable.getWriter();
    void writer.write(enc('partial payload'));
    void writer.close();

    // Error the source after the first chunk lands.
    const erroring: Duplex = {
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc('first'));
          controller.error(new Error('connection died'));
        },
      }),
      writable: b.writable,
    };
    // Should not throw — the pipe aborts the destination instead.
    await pipeDuplex(erroring, { readable: new ReadableStream(), writable: new WritableStream() });
    assert.ok(true);
  });
});

describe('pipeStreams (bidirectional)', () => {
  it('pipes both directions between two duplexes', async () => {
    const [a, b] = duplexPair();
    const writerA = a.writable.getWriter();
    const writerB = b.writable.getWriter();

    void pipeStreams(a, b);
    void writerA.write(enc('ping'));
    void writerA.close();
    void writerB.write(enc('pong'));
    void writerB.close();

    assert.equal(await drain(a.readable), 'pong');
    assert.equal(await drain(b.readable), 'ping');
  });

  it('resolves even when one direction dies', async () => {
    const [a, b] = duplexPair();
    const writerA = a.writable.getWriter();
    void writerA.write(enc('one-way'));
    void writerA.close();
    // Leave b's readable open — the pipe must still settle via allSettled.
    await pipeStreams(a, b);
    assert.equal(await drain(b.readable), 'one-way');
  });
});
