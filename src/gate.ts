// 1. Relative path: src/gate.ts
// 2. Description: The trusted-swarm gate — the beacon's hard law.
// 3. Expects: A swarm ID (ledger-derived) and a trusted-peer predicate.
// 4. Provides: Boot gating (no trusted swarm = beacon does not exist) and per-connection admission.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

/**
 * The gate is the beacon's reason to exist. A beacon boots ONLY with a swarm ID
 * and a way to ask the swarm whether a peer is trusted. Without both, the beacon
 * must not bind a port, advertise, or answer anything — silent nonexistence.
 */
export interface BeaconGate {
  /** Ledger-derived swarm ID this beacon serves. Nothing else exists to it. */
  readonly swarmId: string;
  /** Returns true only for peers the swarm's TrustRegistry marks trusted. */
  readonly isTrustedPeer: (peerId: string) => boolean;
  /** Dials a trusted swarm peer and returns its duplex stream (libp2p binding wires this). */
  readonly dialTarget: (peerId: string) => Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }>;
}

export interface GateVerdict {
  readonly admitted: boolean;
  /** Always populated on rejection; empty on admission. */
  readonly reason: string;
}

/** Boot check: refuse to start without a swarm ID, a trust predicate, and a target dialer. */
export function assertGateReady(gate: BeaconGate): void {
  if (typeof gate.swarmId !== 'string' || !/^0x[0-9a-f]{64}$/.test(gate.swarmId)) {
    throw new Error('Beacon boot refused: no trusted swarm (swarmId must be a ledger-derived 0x + 64 hex id)');
  }
  if (typeof gate.isTrustedPeer !== 'function') {
    throw new Error('Beacon boot refused: no trusted swarm (isTrustedPeer predicate missing)');
  }
  if (typeof gate.dialTarget !== 'function') {
    throw new Error('Beacon boot refused: no trusted swarm (dialTarget missing — the beacon cannot reach the swarm)');
  }
}

/** Per-connection admission: unknown swarm = silent nonexistence, untrusted peer = silent nonexistence. */
export function checkConnection(gate: BeaconGate, peerSwarmId: string | undefined, peerId: string): GateVerdict {
  if (peerSwarmId !== gate.swarmId) {
    return { admitted: false, reason: 'unknown-swarm' };
  }
  if (!gate.isTrustedPeer(peerId)) {
    return { admitted: false, reason: 'untrusted-peer' };
  }
  return { admitted: true, reason: '' };
}
