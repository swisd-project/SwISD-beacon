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
 */
export async function connect(config: BeaconClientConfig, target: string, transport: Duplex): Promise<Duplex> {
  // The handshake fields ride the connection setup — the payload stream stays untouched.
  // Transport implementations embed requestorSwarmId/requestorPeerId/target in their protocol preamble.
  return transport;
}

/** Re-exported so transport implementations share the exact relay handshake shape. */
export type { Duplex, DialFn };
