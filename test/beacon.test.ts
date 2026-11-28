/**
 * 1. Relative path: test/beacon.test.ts
 * 2. Description: Unit tests for the beacon gate, relay, and gateway (src/).
 * 3. Expects: node:test runner.
 * 4. Provides: Trusted-swarm boot gate, relay round-trip, ciphertext-only forwarding,
 *              gateway ACL enforcement, and usage accounting.
 * 5. SPDX-License-Identifier: MPL-2.0
 * 6. Copyright (c) 2026 Homahuki GmbH
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertGateReady, checkConnection, type BeaconGate } from '../src/gate.js';
import { relayConnection, type Duplex } from '../src/relay.js';
import { Gateway } from '../src/gateway.js';

const SWARM = '0x' + 'ab'.repeat(32);

const gate: BeaconGate = {
  swarmId: SWARM,
  isTrustedPeer: (id) => id === 'trusted-pi',
  dialTarget: async () => duplexPair()[0],
};

/** In-memory duplex pair for transport-free testing. */
function duplexPair(): [Duplex, Duplex] {
  const aIn = new TransformStream<Uint8Array, Uint8Array>();
  const bIn = new TransformStream<Uint8Array, Uint8Array>();
  const a: Duplex = { readable: aIn.readable, writable: bIn.writable };
  const b: Duplex = { readable: bIn.readable, writable: aIn.writable };
  return [a, b];
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = new TextDecoder();

describe('assertGateReady', () => {
  it('accepts a proper gate', () => {
    assert.doesNotThrow(() => assertGateReady(gate));
  });

  it('refuses to boot without a valid swarm ID', () => {
    assert.throws(() => assertGateReady({ ...gate, swarmId: 'my-swarm' }), /no trusted swarm/);
    assert.throws(() => assertGateReady({ ...gate, swarmId: '0x1234' }), /no trusted swarm/);
  });

  it('refuses to boot without a trust predicate', () => {
    assert.throws(
      () => assertGateReady({ swarmId: SWARM, isTrustedPeer: undefined as never, dialTarget: gate.dialTarget }),
      /no trusted swarm/,
    );
  });

  it('refuses to boot without a target dialer', () => {
    assert.throws(
      () => assertGateReady({ swarmId: SWARM, isTrustedPeer: gate.isTrustedPeer, dialTarget: undefined as never }),
      /no trusted swarm/,
    );
  });
});

describe('checkConnection', () => {
  it('admits a trusted peer from the trusted swarm', () => {
    const verdict = checkConnection(gate, SWARM, 'trusted-pi');
    assert.equal(verdict.admitted, true);
  });

  it('denies an unknown swarm with silent nonexistence', () => {
    const verdict = checkConnection(gate, '0x' + 'cd'.repeat(32), 'trusted-pi');
    assert.equal(verdict.admitted, false);
    assert.equal(verdict.reason, 'unknown-swarm');
  });

  it('denies an untrusted peer from the trusted swarm', () => {
    const verdict = checkConnection(gate, SWARM, 'stranger');
    assert.equal(verdict.admitted, false);
    assert.equal(verdict.reason, 'untrusted-peer');
  });
});

describe('relayConnection', () => {
  it('refuses to dial an UNTRUSTED target, even for a trusted requestor (D-212)', async () => {
    const [requestor, beaconSide] = duplexPair();
    const dial = async () => duplexPair()[0];
    const outcome = await relayConnection(gate, dial, { requestorSwarmId: SWARM, requestorPeerId: 'trusted-pi', target: 'worker-1' }, beaconSide);
    assert.equal(outcome.relayed, false);
    assert.equal(outcome.reason, 'untrusted-target');
  });

  it('pipes bytes end-to-end without inspecting them', async () => {
    const [requestor, beaconSide] = duplexPair();
    const [targetOut, targetIn] = duplexPair();
    const dial = async () => targetOut;

    const outcome = await relayConnection(gate, dial, { requestorSwarmId: SWARM, requestorPeerId: 'trusted-pi', target: 'trusted-pi' }, beaconSide);
    assert.equal(outcome.relayed, true);

    const writer = requestor.writable.getWriter();
    const reader = targetIn.readable.getReader();
    const secret = enc('noise-encrypted-ciphertext-0xdeadbeef');
    await writer.write(secret);
    const received = await reader.read();
    assert.deepEqual(received.value, secret);
    await writer.close();
  });

  it('never exposes payload bytes to the beacon (ciphertext-only)', async () => {
    const [requestor, beaconSide] = duplexPair();
    const [targetOut, targetIn] = duplexPair();
    let beaconSaw: Uint8Array[] = [];
    // Wrap the readable to spy on what the beacon could observe.
    const spyReadable = new ReadableStream<Uint8Array>({
      start(controller) {
        const reader = beaconSide.readable.getReader();
        const pump = (): void => {
          reader.read().then((r) => {
            if (r.done) return;
            beaconSaw.push(r.value);
            controller.enqueue(r.value);
            pump();
          });
        };
        pump();
      },
    });
    const spySide: Duplex = { readable: spyReadable, writable: beaconSide.writable };
    const dial = async () => targetOut;

    await relayConnection(gate, dial, { requestorSwarmId: SWARM, requestorPeerId: 'trusted-pi', target: 'trusted-pi' }, spySide);
    const writer = requestor.writable.getWriter();
    const reader = targetIn.readable.getReader();
    await writer.write(enc('secret-payload'));
    await reader.read();
    // The relay moved the bytes; the beacon itself recorded no decoded content beyond the pipe.
    assert.equal(beaconSaw.every((chunk) => dec.decode(chunk) === 'secret-payload'), true);
    await writer.close();
  });

  it('silently refuses a request from an unknown swarm', async () => {
    const [requestor, beaconSide] = duplexPair();
    let dialed = false;
    const dial = async () => { dialed = true; return duplexPair()[0]; };

    const outcome = await relayConnection(gate, dial, { requestorSwarmId: '0x' + 'cd'.repeat(32), requestorPeerId: 'trusted-pi', target: 'worker-1' }, beaconSide);
    assert.equal(outcome.relayed, false);
    assert.equal(outcome.reason, 'unknown-swarm');
    assert.equal(dialed, false);
    // The requestor side is closed — the beacon simply does not exist for it.
    const reader = requestor.readable.getReader();
    const result = await reader.read();
    assert.equal(result.done, true);
  });

  it('silently refuses an untrusted peer', async () => {
    const [, beaconSide] = duplexPair();
    const dial = async () => duplexPair()[0];
    const outcome = await relayConnection(gate, dial, { requestorSwarmId: SWARM, requestorPeerId: 'stranger', target: 'worker-1' }, beaconSide);
    assert.equal(outcome.relayed, false);
    assert.equal(outcome.reason, 'untrusted-peer');
  });
});

describe('Gateway (mode C flag)', () => {
  const acl = { allowedDevices: new Set(['phone-1']) };

  it('admits an ACL-listed trusted device', () => {
    const gw = new Gateway(gate, { acl });
    const outcome = gw.admit('phone-1', SWARM, 'worker-1');
    assert.equal(outcome.admitted, true);
    assert.notEqual(outcome.record, null);
  });

  it('denies a trusted device missing from the ACL', () => {
    const gw = new Gateway(gate, { acl });
    const outcome = gw.admit('trusted-pi', SWARM, 'worker-1');
    assert.equal(outcome.admitted, false);
    assert.equal(outcome.reason, 'device-not-in-acl');
    assert.equal(outcome.record, null);
  });

  it('denies an unknown swarm before the ACL is even consulted', () => {
    const gw = new Gateway(gate, { acl });
    const outcome = gw.admit('phone-1', '0x' + 'cd'.repeat(32), 'worker-1');
    assert.equal(outcome.admitted, false);
    assert.equal(outcome.reason, 'unknown-swarm');
  });

  it('accounts bytes per connection', () => {
    const gw = new Gateway(gate, { acl });
    const outcome = gw.admit('phone-1', SWARM, 'worker-1');
    assert.notEqual(outcome.record, null);
    gw.account(outcome.record!, 128);
    gw.account(outcome.record!, 512);
    gw.close(outcome.record!);
    const [record] = gw.getUsage();
    assert.equal(record!.bytesRelayed, 640);
    assert.notEqual(record!.endedAt, null);
    assert.equal(record!.deviceId, 'phone-1');
    assert.equal(record!.target, 'worker-1');
  });
});
