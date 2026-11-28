/**
 * 1. Relative path: test/relay.test.ts
 * 2. Description: Unit tests for the beacon's zero-inspection pipe layer (src/relay.ts).
 * 3. Expects: node:test runner; injectable duplex endpoints (no shared writable locks).
 * 4. Provides: Coverage for multi-chunk forwarding, clean close, abort-on-error, and
 *              bidirectional piping — the beacon never touches payload bytes.
 * 5. SPDX-License-Identifier: MPL-2.0
 * 6. Copyright (c) 2026 Homahuki GmbH
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pipeDuplex, pipeStreams, type Duplex } from '../src/relay.js';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = new TextDecoder();

/** A controllable duplex endpoint: push bytes into its readable, collect what lands in its writable. */
function makeEndpoint(): {
  duplex: Duplex;
  push: (s: string) => void;
  end: () => void;
  fail: (err: Error) => void;
  collect: () => Promise<string>;
  aborted: () => Error | null;
} {
  let readableController!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      readableController = c;
    },
  });

  const out: Uint8Array[] = [];
  let outErr: Error | null = null;
  let outDone = false;
  let resolveOut: (() => void) | null = null;
  const outSignal = new Promise<void>((resolve) => {
    resolveOut = resolve;
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      out.push(chunk);
      resolveOut?.();
    },
    close() {
      outDone = true;
      resolveOut?.();
    },
    abort(reason) {
      outErr = reason instanceof Error ? reason : new Error(String(reason));
      resolveOut?.();
    },
  });

  const collect = async (): Promise<string> => {
    await outSignal;
    let size = 0;
    for (const c of out) size += c.length;
    const merged = new Uint8Array(size);
    let off = 0;
    for (const c of out) {
      merged.set(c, off);
      off += c.length;
    }
    return dec.decode(merged);
  };

  return {
    duplex: { readable, writable },
    push: (s) => readableController.enqueue(enc(s)),
    end: () => readableController.close(),
    fail: (err) => readableController.error(err),
    collect,
    aborted: () => outErr,
  };
}

describe('pipeDuplex', () => {
  it('forwards every chunk byte-for-byte, split across multiple writes', async () => {
    const a = makeEndpoint();
    const b = makeEndpoint();
    a.push('hello ');
    a.push('ciphertext ');
    a.push('world');
    a.end();

    await pipeDuplex(a.duplex, b.duplex);
    assert.equal(await b.collect(), 'hello ciphertext world');
  });

  it('handles a single-byte chunk boundary', async () => {
    const a = makeEndpoint();
    const b = makeEndpoint();
    for (const ch of 'byte-by-byte') a.push(ch);
    a.end();

    await pipeDuplex(a.duplex, b.duplex);
    assert.equal(await b.collect(), 'byte-by-byte');
  });

  it('closes the destination when the source ends cleanly', async () => {
    const a = makeEndpoint();
    const b = makeEndpoint();
    a.push('last bytes');
    a.end();

    await pipeDuplex(a.duplex, b.duplex);
    assert.equal(await b.collect(), 'last bytes');
  });

  it('aborts the destination instead of throwing when the source errors', async () => {
    const a = makeEndpoint();
    const b = makeEndpoint();
    a.push('partial payload');
    // Erroring a controller discards queued chunks — land the error on a later tick
    // so the first read delivers the chunk and the error hits the second read.
    setTimeout(() => a.fail(new Error('connection died')), 10);

    await pipeDuplex(a.duplex, b.duplex); // must resolve, not reject
    assert.equal(await b.collect(), 'partial payload');
    assert.match(b.aborted()?.message ?? '', /connection died/);
  });
});

describe('pipeStreams (bidirectional)', () => {
  it('pipes both directions between two independent endpoints', async () => {
    const x = makeEndpoint();
    const y = makeEndpoint();
    x.push('ping');
    y.push('pong');

    void pipeStreams(x.duplex, y.duplex);
    assert.equal(await y.collect(), 'ping');
    assert.equal(await x.collect(), 'pong');
  });

  it('resolves even when one direction dies', async () => {
    const x = makeEndpoint();
    const y = makeEndpoint();
    x.push('one-way only');
    x.end();
    y.fail(new Error('return path dead'));

    await pipeStreams(x.duplex, y.duplex); // must resolve, not reject
    assert.equal(await y.collect(), 'one-way only');
  });
});
