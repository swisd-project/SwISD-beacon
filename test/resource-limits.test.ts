// 1. Relative path: test/resource-limits.test.ts
// 2. Description: D-213 resource limits — handshake read deadline, dial deadline, default constants.
// 3. Expects: readHandshakeWithTimeout / withDialTimeout and both *_DEFAULT_TIMEOUT_MS exported from src/libp2p.ts.
// 4. Provides: Proof that a slow-drip handshake and a hanging dial are refused by deadline.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHandshakeWithTimeout, HANDSHAKE_DEFAULT_TIMEOUT_MS } from '../src/libp2p.js';
import { withDialTimeout, DIAL_DEFAULT_TIMEOUT_MS } from '../src/libp2p.js';

// NOTE: readHandshake is not exported today. Export a timeout-aware wrapper
// (readHandshakeWithTimeout) and the two default constants from libp2p.ts.

function slowStream(bytesPerTick: number, ticks: number, tickMs = 50): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (i >= ticks) { controller.close(); return; }
      controller.enqueue(new Uint8Array(bytesPerTick).fill(0x61));
      i += 1;
      await new Promise((r) => setTimeout(r, tickMs));
    },
  });
}

test('handshake deadline: a stream that never completes the line times out', async () => {
  const stream = slowStream(1, 1000, 50); // 1 byte/50ms forever-ish, no newline
  await assert.rejects(
    readHandshakeWithTimeout(stream, 150),
    /handshake timeout/
  );
});

test('handshake deadline: a fast valid handshake passes through', async () => {
  const line = new TextEncoder().encode(JSON.stringify({ swarmId: '0x' + 'a'.repeat(64), peerId: 'p', target: 't' }) + '\n');
  const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(line); } });
  const { handshake } = await readHandshakeWithTimeout(stream, 1000);
  assert.equal(handshake.target, 't');
});

test('dial timeout: a hanging dial is refused', async () => {
  await assert.rejects(
    withDialTimeout(() => new Promise<never>(() => {}), 100),
    /dial timeout/
  );
});

test('dial defaults are sane constants', () => {
  assert.equal(HANDSHAKE_DEFAULT_TIMEOUT_MS, 10_000);
  assert.equal(DIAL_DEFAULT_TIMEOUT_MS, 10_000);
});
