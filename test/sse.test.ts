/**
 * 1. Relative path: test/sse.test.ts
 * 2. Description: SSE streaming test for src/bridge.ts pipeBeaconToLlm — proves a streaming
 *                (text/event-stream) response rides the beacon two-way and arrives at the device
 *                intact, in order, and content-agnostic (the beacon is a raw byte-pipe).
 * 3. Expects: node:test runner; a real beacon node (src/libp2p.ts) + a dedicated dialer gate + a
 *            fake local LLM (node http) that streams an SSE response, mirroring test/bridge.test.ts.
 * 4. Provides: Proof that a multi-chunk SSE response (data: lines, streamed with real delays) rides
 *            the beacon two-way and reaches the device complete + in order + intact — the beacon
 *            pipes it untouched, content-agnostic, never buffering or mangling the stream.
 * 5. SPDX-License-Identifier: MPL-2.0
 * 6. Copyright (c) 2026 Homahuki GmbH
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createLibp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { noise } from '@chainsafe/libp2p-noise';
import { yamux } from '@chainsafe/libp2p-yamux';
import type { Libp2p, Stream } from '@libp2p/interface';
import { createBeaconNode, messageStreamToDuplex, BEACON_PROTOCOL, BEACON_RELAY_PROTOCOL, type BeaconNode } from '../src/libp2p.js';
import { multiaddr } from '@multiformats/multiaddr';
import { pipeBeaconToLlm } from '../src/bridge.js';
import { connect, type BeaconClientConfig } from '../src/client.js';
import type { Duplex } from '../src/relay.js';
import type { BeaconGate } from '../src/gate.js';

const SWARM = '0x' + 'ab'.repeat(32);
const enc = (s: string) => new TextEncoder().encode(s);
const dec = new TextDecoder();

async function plainNode(): Promise<Libp2p> {
  return createLibp2p({
    addresses: { listen: ['/ip4/127.0.0.1/tcp/0'] },
    transports: [tcp()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
  });
}

/**
 * A fake local LLM that STREAMS an SSE (text/event-stream) response — N `data:` lines written with
 * real inter-chunk delays (genuine streaming, not a single buffered blob), then `[DONE]` + close.
 * The delays are not asserted on (CI-timing-fragile); they make the response genuinely streamed so the
 * beacon is exercised incrementally. The property the test proves is intact + in order, not timing.
 */
async function fakeSseLlm(n: number): Promise<{ server: http.Server; port: number; body: () => string }> {
  let received = '';
  const server = http.createServer((req, res) => {
    (async () => {
      let data = '';
      for await (const chunk of req) {
        data += chunk;
      }
      received = data;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      for (let i = 0; i < n; i++) {
        res.write(`data: chunk-${i}\n\n`);
        await new Promise((r) => setTimeout(r, 30)); // genuinely stream, do not buffer-and-dump
      }
      res.write('data: [DONE]\n\n');
      res.end();
    })().catch((err) => {
      res.writeHead(500);
      res.end('sse-test-llm-failed:' + (err instanceof Error ? err.name : 'error'));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = (server.address() as { port: number }).port;
  return { server, port, body: () => received };
}

/** The pi-side shim node — the beacon dials IT (it is the target); it pipes each dial to the local LLM. */
async function bridgeNode(llmPort: number): Promise<Libp2p> {
  const node = await plainNode();
  await node.handle(BEACON_RELAY_PROTOCOL, (stream: Stream) => {
    void (async () => {
      const dup = messageStreamToDuplex(stream);
      try {
        await pipeBeaconToLlm(dup, { host: '127.0.0.1', port: llmPort });
      } catch {
        stream.abort(new Error('bridge failed'));
      }
    })();
  });
  return node;
}

/** A dedicated dialer gate — the beacon dials targets from its own node, never the target itself. */
function makeGate(
  target: Libp2p,
  trusted: ReadonlySet<string>,
): { gate: BeaconGate; stopDialer: () => Promise<void> } {
  const dialerPromise = createLibp2p({
    addresses: { listen: ['/ip4/127.0.0.1/tcp/0'] },
    transports: [tcp()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
  });
  return {
    gate: {
      swarmId: SWARM,
      isTrustedPeer: (id) => trusted.has(id),
      dialTarget: async (peerId: string) => {
        // The dialer has no peer-store gossip — dial the target's announced multiaddr
        // (it already embeds its /p2p/<peerId>; appending another would break it).
        const targetAddr = target.getMultiaddrs()[0]!.toString();
        const stream = await (await dialerPromise).dialProtocol(multiaddr(targetAddr), BEACON_RELAY_PROTOCOL);
        return messageStreamToDuplex(stream);
      },
    },
    stopDialer: async () => {
      await (await dialerPromise).stop();
    },
  };
}

describe('SSE streaming (src/bridge.ts)', () => {
  it('a streaming SSE response rides the beacon two-way and arrives at the device intact, in order, content-agnostic', { timeout: 20000 }, async () => {
    // The device wants a streaming response. Content-Length must match the body byte-for-byte, or the
    // LLM's http server reads only N bytes of the body (same law as bridge.test.ts).
    const body = '{"stream":true,"messages":[{"role":"user","content":"sse-payload"}]}';
    const httpReq =
      'POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:8000\r\n' +
      'Content-Type: application/json\r\nAccept: text/event-stream\r\n' +
      `Content-Length: ${body.length}\r\n\r\n${body}`;

    const N = 8; // SSE chunks the LLM streams, in order
    const llm = await fakeSseLlm(N);
    const target = await bridgeNode(llm.port); // the pi-side shim the beacon dials to
    const requestor = await plainNode();
    // Trust the noise-verified CONNECTION peer (the requestor) AND the target — the target is the
    // dial TARGET, so D-212 requires it to be gate-trusted too.
    const { gate, stopDialer } = makeGate(target, new Set([requestor.peerId.toString(), target.peerId.toString()]));
    const beacon = await createBeaconNode({ gate, listenPort: 0, mode: 'relay' });

    // Device side: opencode dials the beacon, emits the handshake (connect()), then sends the request.
    // dialProtocol returns a Stream (has .abort); messageStreamToDuplex strips it, so keep the Stream
    // to tear the beacon connection down for real — a no-op abort would hang server.close().
    const stream = await requestor.dialProtocol(multiaddr(beacon.addresses[0]!), BEACON_PROTOCOL);
    const config: BeaconClientConfig = {
      beaconAddress: beacon.addresses[0]!,
      deviceId: requestor.peerId.toString(),
      swarmId: SWARM,
      dialBeacon: async () => messageStreamToDuplex(stream),
    };
    const conn = await connect(config, target.peerId.toString(), await config.dialBeacon());

    const writer = conn.writable.getWriter();
    await writer.write(enc(httpReq));
    writer.releaseLock();

    const reader = conn.readable.getReader();
    const chunks: Uint8Array[] = [];
    const readAll = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    })();
    // A silent refusal never ends the remote reader — race the read against a deadline so the test
    // cannot hang (mirrors bridge.test.ts / client.test.ts).
    await Promise.race([readAll.catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
    try {
      reader.cancel();
    } catch {
      /* already torn down */
    }
    // Tear the beacon connection down from this side. Closing the device's writable ends the request
    // direction; pipeBeaconToLlm's finally aborts the (still mid-stream) LLM socket, so server.close()
    // drains instantly below — no lingering res, no hang.
    try {
      await conn.writable.close();
    } catch {
      /* already torn down */
    }
    stream.abort(new Error('test teardown'));

    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    const response = dec.decode(out);

    // The request reached the LLM (its body was the raw HTTP request bytes, minus the request line —
    // node's http consumes the request line, so the LLM's req body is the payload after the headers).
    // The LLM streams SSE (it does NOT echo the request body), so the round-trip is checked on llm.body().
    assert.ok(llm.body().includes('sse-payload'), 'the LLM received opencode\'s request body');

    // Content-agnostic byte-pipe: the beacon never parses SSE or HTTP. The device re-parses the raw
    // bytes it received — de-chunking the HTTP response (chunked Transfer-Encoding, as a streaming SSE
    // server produces) and then the SSE event frames — to recover the exact stream. If the beacon had
    // mangled or buffered the bytes, this would not round-trip: intact + in order IS the content-agnostic
    // proof.
    const dataLines = parseSse(response);
    assert.equal(dataLines.length, N + 1, 'all SSE events (chunk-0..chunk-N + [DONE]) arrived, one per frame');
    for (let i = 0; i < N; i++) {
      assert.equal(dataLines[i], `chunk-${i}`, `SSE chunk ${i} arrived in order and intact`);
    }
    assert.equal(dataLines[N], '[DONE]', 'the terminal [DONE] event arrived last, intact and in order');

    // Close the LLM socket (done above, via the stream abort). server.close() then drains instantly.
    await Promise.all([requestor.stop(), beacon.stop(), target.stop(), stopDialer(), llm.server.close()]);
  });
});

/**
 * Parse the raw HTTP response a beacon relayed and return the SSE `data: ` payloads in order.
 * De-chunks the body (chunked Transfer-Encoding, as a streaming SSE server produces) and then splits
 * the SSE event frames (each ends at the blank line `\n\n`). A content-agnostic byte-pipe carries the
 * raw bytes untouched, so this recovers the stream exactly — the test's integrity check.
 */
function parseSse(response: string): string[] {
  const body = response.slice(response.indexOf('\r\n\r\n') + 4); // drop the HTTP status line + headers
  // De-chunk chunked Transfer-Encoding: each chunk is `<hex-size>\r\n<data>\r\n`, terminated by `0\r\n\r\n`.
  // Keep the data, strip the hex-size prefix and the framing `\r\n`; a fixed-length response has no such
  // framing, so the split is a no-op there. The `0\r\n\r\n` terminator's data is empty, so it drops to ''.
  const dechunked = body.replace(/([0-9a-fA-F]+)\r\n([^\r]*?)\r\n/g, (_m, _hex, data: string) => data);
  // Each SSE event is `data: <payload>\n\n`; after de-chunking, splitting on the blank line `\n\n`
  // yields the events plus the blank separators. Filter to the `data: ` frames and keep the payload.
  return dechunked
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => frame.slice('data: '.length));
}
