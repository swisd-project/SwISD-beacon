// 1. Relative path: src/boot.ts
// 2. Description: Boot script — builds a BeaconGate from a validated config and starts the beacon node.
// 3. Expects: A BeaconConfig (src/config.ts). Hard law honored: no trusted swarm, no boot.
// 4. Provides: startBeacon() — the one call a host process needs; relay and gateway modes.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { peerIdFromString } from '@libp2p/peer-id';
import { assertGateReady, type BeaconGate } from './gate.js';
import { Gateway } from './gateway.js';
import {
  BEACON_RELAY_PROTOCOL,
  createBeaconNode,
  messageStreamToDuplex,
  type BeaconNode,
} from './libp2p.js';
import type { Duplex } from './relay.js';
import type { BeaconConfig } from './config.js';

/**
 * Boots the beacon described by `config`.
 * Trust source: the config's trustedPeers allowlist (standalone setup — a live
 * TrustRegistry can replace the predicate, the gate doesn't care where truth comes from).
 */
export async function startBeacon(config: BeaconConfig): Promise<BeaconNode> {
  // The gate needs a dialer, the dialer needs the node — wired through a mutable ref,
  // closed over before the node exists, enforced by assertGateReady before first use.
  let dial: ((peerId: string) => Promise<Duplex>) | null = null;

  const gate: BeaconGate = {
    swarmId: config.swarmId,
    isTrustedPeer: (peerId) => config.trustedPeers.includes(peerId),
    dialTarget: async (peerId) => {
      if (!dial) throw new Error('beacon boot refused: dialTarget wired before node start');
      return dial(peerId);
    },
  };

  // Hard law check up front — refuse before any port binds or anything advertises.
  assertGateReady(gate);

  const gateway =
    config.mode === 'gateway'
      ? new Gateway(gate, { acl: { allowedDevices: new Set(config.trustedPeers) } })
      : undefined;

  const beacon = await createBeaconNode({
    gate,
    listenPort: config.listenPort,
    mode: config.mode,
    gateway,
    lan: config.lan,
  });

  dial = async (peerId) => {
    const stream = await beacon.node.dialProtocol(peerIdFromString(peerId), BEACON_RELAY_PROTOCOL);
    return messageStreamToDuplex(stream);
  };

  return beacon;
}
