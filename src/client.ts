// 1. Relative path: src/client.ts
// 2. Description: The end-device client contract — the smallest possible way for a user's server to reach a swarm through a beacon.
// 3. Expects: A beacon address and the device's swarm credentials.
// 4. Provides: A connect() that presents swarm ID + peer ID to the beacon and returns a duplex stream.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import type { Duplex, DialFn } from './relay.js';

export interface BeaconClientConfig {
  /** Where the beacon listens (multiaddr or host:port — transport decides). */
  readonly beaconAddress: string;
  /** The device's own peer ID in the swarm. */
  readonly deviceId: string;
  /** Ledger-derived swarm ID — the beacon is invisible without it. */
  readonly swarmId: string;
  /** Opens the connection to the beacon (transport-agnostic: libp2p, TCP, HTTP upgrade). */
  readonly dialBeacon: DialFn;
}

/**
 * Connects the device through the beacon to `target`.
 * The beacon admits only if the swarm ID matches and the device is trusted/ACL'd.
 *
 * Emits the one newline-JSON handshake line `readHandshake` (src/libp2p.ts) expects,
 * then hands the duplex back so the payload stream that follows flows untouched — the
 * beacon pipes it two-way, ciphertext-only. A refused connection (silent nonexistence,
 * D-b3) surfaces here as a write failure / aborted stream, never a protocol-level "no".
 */
export async function connect(config: BeaconClientConfig, target: string, transport: Duplex): Promise<Duplex> {
  // Fields mirror the beacon's BeaconHandshake (src/libp2p.ts):
  //  - swarmId: must equal the gate, or the beacon refuses (silent nonexistence).
  //  - peerId : self-declared, UNVERIFIED — the beacon admits on the noise-verified
  //             connection peer, never this field (D-b1); it is carried for identity only.
  //  - target : the dial target — must be gate-trusted, or the beacon refuses (D-212).
  const handshake = JSON.stringify({ swarmId: config.swarmId, peerId: config.deviceId, target }) + '\n';
  // Write the handshake as the FIRST thing on the wire, then release the lock so the
  // caller may write the payload onto the same stream — the beacon reads the line, then
  // pipes the rest two-way. A write failure (silent refusal) propagates to the caller.
  const writer = transport.writable.getWriter();
  try {
    await writer.write(new TextEncoder().encode(handshake));
  } finally {
    writer.releaseLock();
  }
  return transport;
}

/** Re-exported so transport implementations share the exact relay handshake shape. */
export type { Duplex, DialFn };
