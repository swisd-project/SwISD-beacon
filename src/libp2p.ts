// 1. Relative path: src/libp2p.ts
// 2. Description: The beacon's libp2p transport binding — a real beacon node for LAN and online p2p.
// 3. Expects: A BeaconGate (trusted swarm) and a mode ('relay' | 'gateway').
// 4. Provides: A libp2p node advertising over mDNS, serving the beacon relay protocol with a
//              newline-JSON handshake, gate admission, and ciphertext-only piping.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { createLibp2p, type Libp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { mdns } from '@libp2p/mdns';
import { noise } from '@chainsafe/libp2p-noise';
import { yamux } from '@chainsafe/libp2p-yamux';
import { peerIdFromString } from '@libp2p/peer-id';
import type { Stream } from '@libp2p/interface';
import { assertGateReady, checkConnection, type BeaconGate } from './gate.js';
import { Gateway } from './gateway.js';
import { pipeDuplex } from './relay.js';

export const BEACON_PROTOCOL = '/swisd/beacon/1.0.0';

export interface BeaconNodeConfig {
  readonly gate: BeaconGate;
  readonly listenPort: number;
  /** 'relay' = ciphertext-only piping; 'gateway' = terminate + ACL + accounting. */
  readonly mode: 'relay' | 'gateway';
  /** Required when mode === 'gateway'. */
  readonly gateway?: Gateway;
}

export interface BeaconHandshake {
  readonly swarmId: string;
  readonly peerId: string;
  /** Target peer ID in the swarm (multiaddr dialing is a later extension). */
  readonly target: string;
}

export interface BeaconNode {
  readonly node: Libp2p;
  /** multiaddr strings the beacon listens on. */
  readonly addresses: ReadonlyArray<string>;
  stop(): Promise<void>;
}

export async function createBeaconNode(config: BeaconNodeConfig): Promise<BeaconNode> {
  // Hard law: no trusted swarm, no beacon.
  assertGateReady(config.gate);
  if (config.mode === 'gateway' && !(config.gateway instanceof Gateway)) {
    throw new Error('Gateway mode requires a Gateway instance');
  }

  const node = await createLibp2p({
    addresses: {
      listen: [`/ip4/0.0.0.0/tcp/${config.listenPort}`],
    },
    transports: [tcp()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    peerDiscovery: [mdns()],
  });

  node.handle(BEACON_PROTOCOL, ({ stream, connection }) => {
    void handleBeaconStream(stream, connection.remotePeer.toString(), config).catch(() => {
      void stream.close();
    });
  });

  const addresses = node.getMultiaddrs().map((addr) => addr.toString());

  return {
    node,
    addresses,
    stop: async () => {
      await node.stop();
    },
  };
}

/** Reads the newline-JSON handshake, admits via the gate, then pipes the remainder to the target. */
async function handleBeaconStream(stream: Stream, connectionPeerId: string, config: BeaconNodeConfig): Promise<void> {
  const { handshake, rest } = await readHandshake(stream);
  const requestorPeerId = handshake.peerId || connectionPeerId;

  let admitted: boolean;
  if (config.mode === 'gateway') {
    const outcome = config.gateway!.admit(requestorPeerId, handshake.swarmId, handshake.target);
    admitted = outcome.admitted;
  } else {
    admitted = checkConnection(config.gate, handshake.swarmId, requestorPeerId).admitted;
  }
  if (!admitted) {
    // Silent nonexistence: close without any beacon-side error channel.
    await stream.close();
    return;
  }

  const targetPeer = peerIdFromString(handshake.target);
  const targetStream = await config.gate.dialTarget(targetPeer.toString());

  // The remainder of the requestor stream flows to the target and back — ciphertext only.
  void pipeDuplex({ readable: rest, writable: stream.writable }, targetStream);
  void pipeDuplex(targetStream, { readable: stream.readable, writable: stream.writable });
}

/** Reads bytes until the first newline; returns the handshake JSON and a stream of the remainder. */
async function readHandshake(stream: Stream): Promise<{ handshake: BeaconHandshake; rest: ReadableStream<Uint8Array> }> {
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let newlineIndex = -1;

  while (newlineIndex === -1) {
    const result = await reader.read();
    if (result.done) {
      throw new Error('beacon handshake: stream ended before handshake line');
    }
    const idx = result.value.indexOf(0x0a);
    if (idx !== -1) {
      chunks.push(result.value.slice(0, idx));
      chunks.push(result.value.slice(idx + 1)); // possibly empty remainder
      newlineIndex = 0;
      break;
    }
    chunks.push(result.value);
  }

  const all = concat(chunks);
  const handshake = JSON.parse(new TextDecoder().decode(all.slice(0, all.indexOf(0x0a)))) as BeaconHandshake;
  const restBytes = all.slice(all.indexOf(0x0a) + 1);

  const rest = new ReadableStream<Uint8Array>({
    start(controller) {
      if (restBytes.length > 0) controller.enqueue(restBytes);
      const pump = (): void => {
        reader.read().then((r) => {
          if (r.done) {
            controller.close();
            return;
          }
          controller.enqueue(r.value);
          pump();
        }, (err) => controller.error(err));
      };
      pump();
    },
  });

  return { handshake, rest };
}

function concat(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const size = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
