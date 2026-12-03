/**
 * 1. Relative path: test/bridge.test.ts
 * 2. Description: End-device transport shim tests for src/bridge.ts pipeBeaconToLlm — the
 *                piece that makes opencode work two-way over the beacon.
 * 3. Expects: node:test runner; a real beacon node (src/libp2p.ts) + a dedicated dialer
 *            gate + a fake local LLM (node http), mirroring test/client.test.ts.
 * 4. Provides: Proof that pipeBeaconToLlm carries opencode's raw HTTP request across the
 *            beacon to the local LLM and pipes the response back two-way end-to-end.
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

/** Dial the beacon's protocol and hand back the Duplex connect() will write the handshake onto. */
async function dialBeaconAsDuplex(requestor: Libp2p, beacon: BeaconNode): Promise<Duplex> {
  const stream = await requestor.dialProtocol(multiaddr(beacon.addresses[0]!), BEACON_PROTOCOL);
  return messageStreamToDuplex(stream);
}

describe('end-device transport shim (src/bridge.ts)', () => {
  it("pipeBeaconToLlm carries opencode's HTTP request across the beacon to the local LLM and back two-way", { timeout: 15000 }, async () => {
    // opencode's request — raw HTTP bytes that ride the beacon duplex verbatim. Content-Length
    // must match the body byte-for-byte, or the LLM's http server reads only N bytes of the body.
    const httpReq = 'POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:8000\r\nContent-Length: 12\r\n\r\nping-payload';

    const llm = await fakeLlm();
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
    // A silent refusal never ends the remote reader — race the read against a deadline, then tear the
    // stream down from this side so the test cannot hang (mirrors client.test.ts).
    await Promise.race([readAll.catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    try {
      reader.cancel();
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
    assert.match(llm.body(), /ping-payload/, "the local LLM received opencode's request body");
    // The LLM's response came back over the beacon duplex to the device, two-way.
    assert.match(response, /llm-saw:/, 'the LLM response relayed back over the beacon to the device');

    await Promise.all([requestor.stop(), beacon.stop(), target.stop(), stopDialer(), llm.server.close()]);
  });
});
