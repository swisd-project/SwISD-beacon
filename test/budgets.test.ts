// test/budgets.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeviceBudgets } from '../src/admission.js';
import { createLibp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { noise } from '@chainsafe/libp2p-noise';
import { yamux } from '@chainsafe/libp2p-yamux';
import type { Libp2p } from '@libp2p/interface';
import { multiaddr } from '@multiformats/multiaddr';
import { createBeaconNode, BEACON_PROTOCOL, type BeaconNode } from '../src/libp2p.js';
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

/** Dials the beacon, sends handshake + payload, collects response (abort-safe, like libp2p.test.ts). */
async function dialBeacon(requestor: Libp2p, beacon: BeaconNode, handshake: object, payload: string): Promise<string> {
  const stream = await requestor.dialProtocol(multiaddr(beacon.addresses[0]!), BEACON_PROTOCOL);
  if (!stream.send(enc(JSON.stringify(handshake) + '\n' + payload))) {
    await stream.onDrain();
  }
  await stream.close();
  const chunks: Uint8Array[] = [];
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

test('budgets: dial failure does not leak the slot (B3) — 3rd of 3 attempts is not budget-refused', { timeout: 20000 }, async () => {
  // Gate whose dialTarget ALWAYS throws: every admitted connection fails at the dial.
  let dialAttempts = 0;
  const gate: BeaconGate = {
    swarmId: SWARM,
    isTrustedPeer: () => true,
    dialTarget: async () => {
      dialAttempts++;
      throw new Error('dial down');
    },
  };
  const requestor = await plainNode();
  // Budget of 2: with the leak, the first two failed dials hold both slots forever
  // and the 3rd connection is refused WITHOUT reaching dialTarget (dialAttempts stays 2).
  const beacon = await createBeaconNode({ gate, listenPort: 0, mode: 'relay', budgets: new DeviceBudgets(2) });
  const target = requestor.peerId.toString(); // valid peerId, gate trusts everything

  for (let i = 0; i < 3; i++) {
    await dialBeacon(requestor, beacon, { swarmId: SWARM, peerId: 'pi-1', target }, 'ping');
  }
  assert.equal(dialAttempts, 3, 'every connection must reach the dial — no slot leaked');

  await Promise.all([requestor.stop(), beacon.stop()]);
});

test('budgets: up to max concurrent admitted, then silently over budget', () => {
  const budgets = new DeviceBudgets(2);
  assert.equal(budgets.tryAcquire('pi'), true);
  assert.equal(budgets.tryAcquire('pi'), true);
  assert.equal(budgets.tryAcquire('pi'), false); // over budget, silent
  assert.equal(budgets.tryAcquire('other'), true); // per-device, not global
});

test('budgets: release frees the slot', () => {
  const budgets = new DeviceBudgets(1);
  budgets.tryAcquire('pi');
  assert.equal(budgets.tryAcquire('pi'), false);
  budgets.release('pi');
  assert.equal(budgets.tryAcquire('pi'), true);
});

test('budgets: release without acquire is a no-op (hostile input)', () => {
  const budgets = new DeviceBudgets(1);
  budgets.release('pi');
  assert.equal(budgets.tryAcquire('pi'), true);
});
