/**
 * 1. Relative path: test/client.test.ts
 * 2. Description: Client-side tests for src/client.ts connect() — the end-device
 *                contract that makes opencode-over-the-beacon possible.
 * 3. Expects: node:test runner; a real beacon node (src/libp2p.ts) + a dedicated
 *            dialer gate + an echo worker, mirroring test/libp2p.test.ts.
 * 4. Provides: Proof that connect() emits the newline-JSON handshake the beacon
 *            consumes and that the payload then relays two-way (request + reply).
 * 5. SPDX-License-Identifier: MPL-2.0
 * 6. Copyright (c) 2026 Homahuki GmbH
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createLibp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { noise } from '@chainsafe/libp2p-noise';
import { yamux } from '@chainsafe/libp2p-yamux';
import type { Libp2p, Stream } from '@libp2p/interface';
import { createBeaconNode, messageStreamToDuplex, BEACON_PROTOCOL, type BeaconNode } from '../src/libp2p.js';
import { multiaddr } from '@multiformats/multiaddr';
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

/** Worker: echoes every byte back on the relay protocol (libp2p v3 MessageStream API). */
async function workerNode(): Promise<Libp2p> {
  const node = await plainNode();
  await node.handle('/swisd/beacon/relay/1.0.0', (stream: Stream) => {
    void (async () => {
      try {
        for await (const chunk of stream) {
          if (!stream.send(chunk)) {
            await stream.onDrain();
          }
        }
        await stream.close();
      } catch {
        stream.abort(new Error('echo worker failed'));
      }
    })();
  });
  return node;
}

/** A dedicated dialer gate — the beacon dials targets from its own node, never the target itself. */
function makeGate(
  worker: Libp2p,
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
        // The dialer has no peer-store gossip — dial the worker's announced multiaddr
        // (it already embeds its /p2p/<peerId>; appending another would break it).
        const workerAddr = worker.getMultiaddrs()[0]!.toString();
        const stream = await (await dialerPromise).dialProtocol(multiaddr(workerAddr), '/swisd/beacon/relay/1.0.0');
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

describe('end-device client (src/client.ts)', () => {
  it('connect() emits the handshake and relays a request + its reply two-way end-to-end', { timeout: 15000 }, async () => {
    const worker = await workerNode();
    const requestor = await plainNode();
    // Trust the noise-verified CONNECTION peer (the requestor) AND the worker — the
    // worker is the dial TARGET, so D-212 requires it to be gate-trusted too.
    const { gate, stopDialer } = makeGate(worker, new Set([requestor.peerId.toString(), worker.peerId.toString()]));
    const beacon = await createBeaconNode({ gate, listenPort: 0, mode: 'relay' });

    const transport = await dialBeaconAsDuplex(requestor, beacon);
    const config: BeaconClientConfig = {
      beaconAddress: beacon.addresses[0]!,
      deviceId: requestor.peerId.toString(),
      swarmId: SWARM,
      dialBeacon: async () => transport,
    };
    const conn = await connect(config, worker.peerId.toString(), transport);

    // Send the opencode-style request payload, then read the echoed reply back.
    const writer = conn.writable.getWriter();
    await writer.write(enc('opencode-request'));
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
    // A silent refusal never ends the remote reader — race the read against a deadline,
    // then tear the stream down from this side so the test cannot hang.
    await Promise.race([readAll.catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    try {
      reader.cancel();
    } catch {
      /* already torn down */
    }
    transport.abort?.(new Error('test teardown'));

    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    assert.equal(dec.decode(out), 'opencode-request', 'two-way relay: request echoed back as the reply');

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop(), stopDialer()]);
  });
});
