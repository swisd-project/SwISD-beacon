/**
 * 1. Relative path: test/tunnel.test.ts
 * 2. Description: E2E mTLS posture (D-202) unit gate for src/tunnel.ts — the content-cipher tunnel
 *                that makes a beacon compromise yield ciphertext only.
 * 3. Expects: node:test runner; a real beacon node (src/libp2p.ts) + a dedicated dialer gate + a
 *            fake local LLM (node http), mirroring test/bridge.test.ts.
 * 4. Provides: Proof that wrapTunnel carries plaintext two-way end-to-end over the beacon AND that
 *            the beacon sees ciphertext only (D-201/D-202) — the plaintext never appears on the wire.
 *            The real-TLS-over-network mTLS is D-210-deferred to deployment; this is its unit gate.
 * 5. SPDX-License-Identifier: MPL-2.0
 * 6. Copyright (c) 2026 Homahuki GmbH
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { Readable, Writable } from 'node:stream';
import { createLibp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { noise } from '@chainsafe/libp2p-noise';
import { yamux } from '@chainsafe/libp2p-yamux';
import type { Libp2p, Stream } from '@libp2p/interface';
import { createBeaconNode, messageStreamToDuplex, BEACON_PROTOCOL, BEACON_RELAY_PROTOCOL, type BeaconNode } from '../src/libp2p.js';
import { multiaddr } from '@multiformats/multiaddr';
import { connect, type BeaconClientConfig } from '../src/client.js';
import { wrapTunnel } from '../src/tunnel.js';
import { pipeStreams, type Duplex } from '../src/relay.js';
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

/** A fake local LLM — an OpenAI-compatible HTTP server that records the request and replies. */
async function fakeLlm(): Promise<{ server: http.Server; port: number; body: () => string }> {
  let received = '';
  const server = http.createServer((req, res) => {
    (async () => {
      let data = '';
      for await (const chunk of req) {
        data += chunk;
      }
      received = data;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ reply: 'llm-saw:' + data }));
    })().catch((err) => {
      res.writeHead(500);
      res.end('bridge-test-llm-failed:' + (err instanceof Error ? err.name : 'error'));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = (server.address() as { port: number }).port;
  return { server, port, body: () => received };
}

/** The pi-side shim the beacon dials: the tunnel opens the beacon duplex, then pipes to the local LLM. */
async function bridgeNode(llmPort: number, key: Uint8Array): Promise<Libp2p> {
  const node = await plainNode();
  await node.handle(BEACON_RELAY_PROTOCOL, (stream: Stream) => {
    void (async () => {
      const beaconDuplex = messageStreamToDuplex(stream);
      // D-202: the tunnel terminates the content cipher at the endpoint; the beacon sees frames only.
      const app = wrapTunnel(beaconDuplex, key);
      const llm = createConnection({ host: '127.0.0.1', port: llmPort });
      try {
        // app (plaintext, from the beacon) <-> LLM. The tunnel is the E2E end; the LLM is the peer.
        await pipeStreams(app, { readable: Readable.toWeb(llm), writable: Writable.toWeb(llm) });
      } finally {
        llm.destroy();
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

describe('E2E mTLS posture (src/tunnel.ts, D-202)', () => {
  it('wrapTunnel carries plaintext two-way over the beacon, and the beacon sees ciphertext only (D-201/D-202)', { timeout: 15000 }, async () => {
    // opencode's request — raw HTTP bytes that ride the tunnel (and thus the beacon) as ciphertext.
    // Content-Length must match the body byte-for-byte, or the LLM's http server reads only N bytes.
    const httpReq = 'POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:8000\r\nContent-Length: 12\r\n\r\nping-payload';

    const key = randomBytes(32); // shared content key (out-of-band in production; D-203/D-204)
    const llm = await fakeLlm();
    const target = await bridgeNode(llm.port, key); // the pi-side tunnel+shim the beacon dials to
    const requestor = await plainNode();
    // Trust the noise-verified CONNECTION peer (the requestor) AND the target — the target is the
    // dial TARGET, so D-212 requires it to be gate-trusted too.
    const { gate, stopDialer } = makeGate(target, new Set([requestor.peerId.toString(), target.peerId.toString()]));
    const beacon = await createBeaconNode({ gate, listenPort: 0, mode: 'relay' });

    // The beacon is a raw byte-pipe: it pipes whatever the device writes. A tap that sits between
    // the device tunnel and the beacon records the exact bytes the beacon sees — to prove D-202.
    const beaconSeen: Buffer[] = [];
    const realTransport = await dialProtocolDuplex(requestor, beacon);
    const transport = newTapDuplex(realTransport, (bytes) => {
      beaconSeen.push(bytes);
    });

    const config: BeaconClientConfig = {
      beaconAddress: beacon.addresses[0]!,
      deviceId: requestor.peerId.toString(),
      swarmId: SWARM,
      dialBeacon: async () => transport,
    };
    // connect() writes the handshake line, then the tunnel takes over — the payload is sealed.
    const conn = await connect(config, target.peerId.toString(), transport);
    // The tunnel seals the app's plaintext; the app writes HTTP, the beacon sees frames only.
    const appTunnel = wrapTunnel(conn, key);

    const writer = appTunnel.writable.getWriter();
    await writer.write(enc(httpReq));
    writer.releaseLock();

    const reader = appTunnel.readable.getReader();
    const chunks: Uint8Array[] = [];
    const readAll = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    })();
    // A silent refusal never ends the remote reader — race the read against a deadline, then tear the
    // stream down from this side so the test cannot hang (mirrors client.test.ts / bridge.test.ts).
    await Promise.race([readAll.catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    try {
      reader.cancel();
    } catch {
      /* already torn down */
    }
    realTransport.abort?.(new Error('test teardown'));

    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    const response = dec.decode(out);

    // The request reached the LLM (its body was the raw HTTP request bytes, minus the request line —
    // node's http consumes the request line, so the LLM's req body is the payload after the headers).
    assert.match(llm.body(), /ping-payload/, 'the local LLM received opencode\'s request body');
    // The LLM's response came back over the beacon duplex to the device, two-way.
    assert.match(response, /llm-saw:/, 'the LLM response relayed back over the beacon to the device');

    // D-201/D-202: a beacon compromise yields ciphertext only — the plaintext never appears on the wire.
    // String (not regex) checks: the ciphertext is random-looking, so the plaintext substring cannot appear.
    const seen = Buffer.concat(beaconSeen).toString('binary');
    assert.ok(seen.length > 0, 'the beacon saw bytes (the tunnel sealed the request onto the wire)');
    assert.ok(!seen.includes('ping-payload'), 'D-202: the plaintext never appears on the beacon wire');
    assert.ok(!seen.includes('POST /v1/chat/completions'), 'D-202: the request line never appears on the beacon wire');

    await Promise.all([requestor.stop(), beacon.stop(), target.stop(), stopDialer(), llm.server.close()]);
  });
});

/** Dial the beacon's protocol and hand back the Duplex connect() will write the handshake onto. */
async function dialProtocolDuplex(requestor: Libp2p, beacon: BeaconNode): Promise<Duplex> {
  const stream = await requestor.dialProtocol(multiaddr(beacon.addresses[0]!), BEACON_PROTOCOL);
  return messageStreamToDuplex(stream);
}

/**
 * A tap that records every byte written to it (what the beacon sees) and forwards it to the real
 * beacon duplex. The readable is the real beacon's readable, so the reply path is untouched.
 */
function newTapDuplex(forward: Duplex, onBytes: (bytes: Uint8Array) => void): Duplex {
  const tapWriter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      onBytes(chunk);
      controller.enqueue(chunk);
    },
  });
  // tap -> beacon (backpressure-native: one reader, one writer).
  void pipeWeb(tapWriter.readable, forward.writable);
  return {
    readable: forward.readable,
    writable: tapWriter.writable,
    abort(reason?: unknown): void {
      forward.abort?.(reason);
    },
  };
}

/** Backpressure-native web-stream pipe — the same discipline relay.ts keeps (one reader, one writer). */
async function pipeWeb(from: ReadableStream<Uint8Array>, to: WritableStream<Uint8Array>): Promise<void> {
  const reader = from.getReader();
  const writer = to.getWriter();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writer.write(value);
    }
    await writer.close();
  } catch (err) {
    try {
      await writer.abort(err instanceof Error ? err : new Error(String(err)));
    } catch {
      /* already torn down */
    }
  } finally {
    reader.releaseLock();
  }
}
