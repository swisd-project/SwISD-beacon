/**
 * 1. Relative path: test/libp2p.test.ts
 * 2. Description: Integration tests for the beacon's libp2p v3 transport binding (src/libp2p.ts).
 * 3. Expects: node:test runner; three in-process libp2p nodes (requestor, beacon, worker).
 * 4. Provides: End-to-end relay round-trip through the beacon, unknown-swarm silent
 *              nonexistence, and gateway-mode accounting.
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
import { Gateway } from '../src/gateway.js';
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

function makeGate(worker: Libp2p, trusted: ReadonlySet<string>): { gate: BeaconGate; stopDialer: () => Promise<void> } {
  // A dedicated dialer node — the gate dials targets from its own node, never the target itself.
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
        // The dedicated dialer has no peer-store gossip — dial the worker's announced multiaddr.
        // The worker's multiaddr already embeds its own /p2p/<peerId> — appending another breaks it.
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
/** Dials the beacon from a separate requestor node, sends the handshake line + payload, collects the echoed response. */
async function dialBeacon(requestor: Libp2p, beacon: BeaconNode, handshake: object, payload: string): Promise<string> {
  const stream = await dial(requestor, beacon.addresses[0]!);
  const line = JSON.stringify(handshake) + '\n';
  const bytes = enc(line + payload);
  // Single send: the handshake line and payload ride one message so the beacon's
  // handshake reader sees the remainder in the same chunk.
  if (!stream.send(bytes)) {
    await stream.onDrain();
  }
  await stream.close();

  const chunks: Uint8Array[] = [];
  // Silent refusal = stream.abort() on the beacon side, and a libp2p abort does NOT
  // end the remote reader — an unguarded for-await here hangs forever (and yamux
  // teardown races if we just walk away). Race the read against a deadline, then
  // tear the stream down from this side regardless of the outcome.
  const readAll = (async () => {
    for await (const chunk of stream) {
      chunks.push(chunk instanceof Uint8Array ? chunk : chunk.subarray());
    }
  })();
  await Promise.race([readAll.catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
  stream.abort(new Error('test teardown'));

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

async function dial(node: Libp2p, addr: string) {
  const { multiaddr } = await import('@multiformats/multiaddr');
  return node.dialProtocol(multiaddr(addr), BEACON_PROTOCOL);
}

describe('beacon libp2p binding', () => {
  it('relays a requestor to a trusted worker end-to-end (handshake identity claim is ignored)', { timeout: 15000 }, async () => {
    const worker = await workerNode();
    const requestor = await plainNode();
    // Trust the noise-verified CONNECTION peer — not any handshake-declared name.
    // D-212: the worker is a dial TARGET, so it must also be gate-trusted.
    const { gate, stopDialer } = makeGate(worker, new Set([requestor.peerId.toString(), worker.peerId.toString()]));
    const beacon = await createBeaconNode({
      gate,
      listenPort: 0,
      mode: 'relay',
    });

    // The handshake CLAIMS 'pi-1' — spoofing a trusted name in one JSON field must buy nothing.
    // Admission binds to the connection's cryptographic identity, which IS in the trust set.
    const response = await dialBeacon(requestor, beacon, { swarmId: SWARM, peerId: 'pi-1', target: worker.peerId.toString() }, 'ping-through-beacon');
    assert.equal(response, 'ping-through-beacon');

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop(), stopDialer()]);
  });

  it('silently refuses a requestor from an unknown swarm', { timeout: 15000 }, async () => {
    const worker = await workerNode();
    const { gate, stopDialer } = makeGate(worker, new Set(['pi-1']));
    const beacon = await createBeaconNode({
      gate,
      listenPort: 0,
      mode: 'relay',
    });
    const requestor = await plainNode();

    const response = await dialBeacon(requestor, beacon, { swarmId: '0x' + 'ff'.repeat(32), peerId: 'pi-1', target: worker.peerId.toString() }, 'ping');
    assert.equal(response, '');

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop(), stopDialer()]);
  });

  it('silently refuses an untrusted peer even when the handshake claims a trusted ID', { timeout: 15000 }, async () => {
    const worker = await workerNode();
    const { gate, stopDialer } = makeGate(worker, new Set(['pi-1']));
    const beacon = await createBeaconNode({
      gate,
      listenPort: 0,
      mode: 'relay',
    });

    // The connection peer is NOT trusted; the handshake CLAIMS the trusted 'pi-1'.
    // Identity spoofing in JSON must be worth exactly nothing: silent nonexistence.
    const requestor = await plainNode();
    const response = await dialBeacon(requestor, beacon, { swarmId: SWARM, peerId: 'pi-1', target: worker.peerId.toString() }, 'ping');
    assert.equal(response, '');

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop(), stopDialer()]);
  });

  it('gateway mode admits the verified connection device and accounts bytes', { timeout: 15000 }, async () => {
    const worker = await workerNode();
    const requestor = await plainNode();
    const connectionPeerId = requestor.peerId.toString();
    // The requestor is in the ACL; the worker is the dial TARGET, so it too must be
    // gate-trusted (D-212). Trusting only the requestor would be a laundering hole.
    const { gate, stopDialer } = makeGate(worker, new Set([connectionPeerId, worker.peerId.toString()]));
    const gateway = new Gateway(gate, { acl: { allowedDevices: new Set([connectionPeerId]) } });
    const beacon = await createBeaconNode({ gate, listenPort: 0, mode: 'gateway', gateway });

    // Handshake claims 'phone-1'; the ACL decision binds to the verified connection ID.
    const response = await dialBeacon(requestor, beacon, { swarmId: SWARM, peerId: 'phone-1', target: worker.peerId.toString() }, 'hello-device');
    assert.equal(response, 'hello-device');
    const usage = gateway.getUsage();
    assert.equal(usage.length, 1);
    assert.equal(usage[0]!.deviceId, connectionPeerId);

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop(), stopDialer()]);
  });

  it('gateway mode silently refuses a dial to an untrusted target (D-212 mode-agnostic)', { timeout: 15000 }, async () => {
    const worker = await workerNode();
    const requestor = await plainNode();
    const connectionPeerId = requestor.peerId.toString();
    // The requestor is in the ACL, but the TARGET is NOT gate-trusted — the beacon
    // must not turn an ACL'd device into a laundering dial toward a stranger.
    const { gate, stopDialer } = makeGate(worker, new Set([connectionPeerId]));
    const gateway = new Gateway(gate, { acl: { allowedDevices: new Set([connectionPeerId]) } });
    const beacon = await createBeaconNode({ gate, listenPort: 0, mode: 'gateway', gateway });

    const response = await dialBeacon(requestor, beacon, { swarmId: SWARM, peerId: 'phone-1', target: worker.peerId.toString() }, 'hello-device');
    assert.equal(response, '');

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop(), stopDialer()]);
  });

  it('drops a peer that drips bytes with no newline (handshake memory-DoS cap)', { timeout: 15000 }, async () => {
    const worker = await workerNode();
    const requestor = await plainNode();
    const { gate, stopDialer } = makeGate(worker, new Set([requestor.peerId.toString()]));
    const beacon = await createBeaconNode({ gate, listenPort: 0, mode: 'relay' });

    // 8 KB, no newline — way past the 4 KB handshake cap. The beacon must abort
    // the stream (silent nonexistence), not buffer it, and stay alive for the next peer.
    const stream = await dial(requestor, beacon.addresses[0]!);
    stream.send(new Uint8Array(8192).fill(0x61)); // 'a' × 8192, zero newlines
    const chunks: Uint8Array[] = [];
    // Same termination discipline as dialBeacon: an abort never ends the remote reader.
    const readAll = (async () => {
      for await (const chunk of stream) {
        chunks.push(chunk instanceof Uint8Array ? chunk : chunk.subarray());
      }
    })();
    await Promise.race([readAll.catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    stream.abort(new Error('test teardown'));
    const received = chunks.length === 0 ? '' : dec.decode(chunks[0]!.subarray(0, 64));
    assert.equal(received, '');

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop(), stopDialer()]);
  });
});
