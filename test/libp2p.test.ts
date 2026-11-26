/**
 * 1. Relative path: test/libp2p.test.ts
 * 2. Description: Integration tests for the beacon's libp2p transport binding (src/libp2p.ts).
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
import { createBeaconNode, BEACON_PROTOCOL, type BeaconNode } from '../src/libp2p.js';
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

/** Worker: echoes every byte back on the relay protocol. */
async function workerNode(): Promise<Libp2p> {
  const node = await plainNode();
  await node.handle('/swisd/beacon/relay/1.0.0', ({ stream }: { stream: Stream }) => {
    void stream.readable.pipeTo(stream.writable).catch(() => undefined);
  });
  return node;
}

function makeGate(worker: Libp2p, trusted: ReadonlySet<string>): BeaconGate {
  return {
    swarmId: SWARM,
    isTrustedPeer: (id) => trusted.has(id),
    dialTarget: async (peerId: string) => {
      const stream = await worker.dialProtocol(peerId, '/swisd/beacon/relay/1.0.0');
      return { readable: stream.readable, writable: stream.writable };
    },
  };
}

/** Dials the beacon, sends the handshake line + payload, collects the echoed response. */
async function dialBeacon(beacon: BeaconNode, handshake: object, payload: string): Promise<string> {
  const stream = await dial(beacon.node, beacon.addresses[0]!);
  const writer = stream.writable.getWriter();
  await writer.write(enc(JSON.stringify(handshake) + '\n'));
  await writer.write(enc(payload));
  await writer.close();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    chunks.push(r.value);
  }
  return dec.decode(concat(chunks));
}

async function dial(node: Libp2p, addr: string) {
  const { multiaddr } = await import('@multiformats/multiaddr');
  return node.dialProtocol(multiaddr(addr), BEACON_PROTOCOL);
}

function concat(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const size = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

describe('beacon libp2p binding', () => {
  it('relays a requestor to a trusted worker end-to-end', async () => {
    const worker = await workerNode();
    const beacon = await createBeaconNode({
      gate: makeGate(worker, new Set(['pi-1'])),
      listenPort: 0,
      mode: 'relay',
    });
    const requestor = await plainNode();

    // The requestor claims pi-1's identity for the handshake (identity binding is the transport's job).
    const response = await dialBeacon(beacon, { swarmId: SWARM, peerId: 'pi-1', target: worker.peerId.toString() }, 'ping-through-beacon');
    assert.equal(response, 'ping-through-beacon');

    await Promise.all([requestor.stop(), beacon.stop(), worker.stop()]);
  });

  it('silently refuses a requestor from an unknown swarm', async () => {
    const worker = await workerNode();
    const beacon = await createBeaconNode({
      gate: makeGate(worker, new Set(['pi-1'])),
      listenPort: 0,
      mode: 'relay',
    });

    const response = await dialBeacon(beacon, { swarmId: '0x' + 'ff'.repeat(32), peerId: 'pi-1', target: worker.peerId.toString() }, 'ping');
    assert.equal(response, '');

    await Promise.all([beacon.stop(), worker.stop()]);
  });

  it('silently refuses an untrusted peer', async () => {
    const worker = await workerNode();
    const beacon = await createBeaconNode({
      gate: makeGate(worker, new Set(['pi-1'])),
      listenPort: 0,
      mode: 'relay',
    });

    const response = await dialBeacon(beacon, { swarmId: SWARM, peerId: 'stranger', target: worker.peerId.toString() }, 'ping');
    assert.equal(response, '');

    await Promise.all([beacon.stop(), worker.stop()]);
  });

  it('gateway mode admits ACL devices and accounts bytes', async () => {
    const worker = await workerNode();
    const gateway = new Gateway(
      { swarmId: SWARM, isTrustedPeer: () => true, dialTarget: makeGate(worker, new Set()).dialTarget },
      { acl: { allowedDevices: new Set(['phone-1']) } },
    );
    const beacon = await createBeaconNode({ gate: makeGate(worker, new Set(['phone-1'])), listenPort: 0, mode: 'gateway', gateway });

    const response = await dialBeacon(beacon, { swarmId: SWARM, peerId: 'phone-1', target: worker.peerId.toString() }, 'hello-device');
    assert.equal(response, 'hello-device');
    const usage = gateway.getUsage();
    assert.equal(usage.length, 1);
    assert.equal(usage[0]!.deviceId, 'phone-1');

    await Promise.all([beacon.stop(), worker.stop()]);
  });
});
