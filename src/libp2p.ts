// 1. Relative path: src/libp2p.ts
// 2. Description: The beacon's libp2p v3 transport binding — a real beacon node for LAN and online p2p.
// 3. Expects: A BeaconGate (trusted swarm) and a mode ('relay' | 'gateway'). libp2p v3 MessageStream API.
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
import type { Stream, MessageStream } from '@libp2p/interface';
import { assertGateReady, type BeaconGate } from './gate.js';
import { checkConnection } from './gate.js';
import { checkAdmission, type AdmissionRegistry } from './admission.js';
import { Gateway } from './gateway.js';
import { pipeDuplex, type Duplex } from './relay.js';

export const BEACON_PROTOCOL = '/swisd/beacon/1.0.0';
export const BEACON_RELAY_PROTOCOL = '/swisd/beacon/relay/1.0.0';

export interface BeaconNodeConfig {
  readonly gate: BeaconGate;
  readonly listenPort: number;
  /** 'relay' = ciphertext-only piping; 'gateway' = terminate + ACL + accounting. */
  readonly mode: 'relay' | 'gateway';
  /** Required when mode === 'gateway'. */
  readonly gateway?: Gateway;
  /**
   * LAN advertise over mDNS. DEFAULT OFF — maximum-security posture: the beacon
   * is silent nonexistence to strangers, and mDNS shouts its existence to the whole
   * wire. Enable only on a LAN you trust.
   */
  readonly lan?: boolean;
  /** Optional device-key registry — an ADDITIONAL door on top of the gate (D-203). Absent = gate only (back-compat). */
  readonly admission?: AdmissionRegistry;
}

export interface BeaconHandshake {
  readonly swarmId: string;
  /** SELF-DECLARED, UNVERIFIED — never used for admission (identity is the connection's job). */
  readonly peerId: string;
  /** Target peer ID in the swarm (multiaddr dialing is a later extension). */
  readonly target: string;
  /**
   * Key presentation, when the requestor carries a device key. Arrives over the
   * noise-encrypted transport; keyId is the deviceId, which IS the verified
   * connection peer id — a mismatched keyId is treated as no key presented.
   */
  readonly auth?: { readonly keyId: string; readonly key: string };
}

export interface BeaconNode {
  readonly node: Libp2p;
  /** multiaddr strings the beacon listens on. */
  readonly addresses: ReadonlyArray<string>;
  stop(): Promise<void>;
}

/** Adapts a libp2p v3 MessageStream to the transport-agnostic Duplex contract. */
export function messageStreamToDuplex(stream: MessageStream): Duplex {
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      void (async () => {
        try {
          for await (const chunk of stream) {
            controller.enqueue(chunk instanceof Uint8Array ? chunk : chunk.subarray());
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      })();
    },
  });

  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      if (!stream.send(chunk)) {
        await stream.onDrain();
      }
    },
    async close() {
      await stream.close();
    },
    async abort(reason) {
      stream.abort(reason instanceof Error ? reason : new Error(String(reason)));
    },
  });

  return { readable, writable };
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
    peerDiscovery: config.lan ? [mdns()] : [],
  });

  node.handle(BEACON_PROTOCOL, (stream, connection) => {
    void handleBeaconStream(stream, connection.remotePeer.toString(), config).catch((err) => {
      console.error('[beacon] handler failed:', err);
      stream.abort(new Error('beacon stream handler failed'));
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
  // Exactly ONE adapter per stream — the handshake and the piping share it.
  const streamDuplex = messageStreamToDuplex(stream);
  const { handshake, rest } = await readHandshake(streamDuplex.readable);
  // SECURITY: admission identity is ONLY the noise-verified connection peer.
  // handshake.peerId is self-declared, unverified text — a stranger could claim any
  // trusted identity with one JSON field. It is never consulted for admission.
  const requestorPeerId = connectionPeerId;

  let admitted: boolean;
  if (config.mode === 'gateway') {
    const outcome = config.gateway!.admit(requestorPeerId, handshake.swarmId, handshake.target);
    admitted = outcome.admitted;
  } else {
    const verdict = checkAdmission(
      config.admission,
      config.gate,
      handshake.swarmId,
      requestorPeerId,
      handshake.auth?.keyId === requestorPeerId ? handshake.auth.key : undefined,
      handshake.target, // D-212: the dial target must be gate-trusted, not just dialable
    );
    admitted = verdict.admitted;
  }
  if (!admitted) {
    // Silent nonexistence: abort (RST-style), never a clean close — a clean close
    // would tell a prober that a beacon exists, understood the protocol, and said no.
    stream.abort(new Error('refused'));
    return;
  }

  const targetPeer = peerIdFromString(handshake.target);
  const targetDuplex = await config.gate.dialTarget(targetPeer.toString());

  // The remainder of the requestor stream flows to the target and back — ciphertext only.
  // S4 KNOWN STUB: in gateway mode `outcome.record` is created above but NEVER accounted —
  // this pipe bypasses gateway.account()/close() entirely. See Gateway class doc for the
  // wake-up conditions. Do not enable gateway mode until S4 is landed.
  void pipeDuplex({ readable: rest, writable: targetDuplex.writable }, targetDuplex);
  void pipeDuplex(targetDuplex, streamDuplex);
}

/** Max handshake line: 4 KB is generous for swarmId + peerId + target. Beyond it = hostile, dropped. */
const HANDSHAKE_MAX_BYTES = 4096;

/** Reads bytes until the first newline (≤ HANDSHAKE_MAX_BYTES); returns the handshake JSON and a stream of the remainder. */
async function readHandshake(source: ReadableStream<Uint8Array>): Promise<{ handshake: BeaconHandshake; rest: ReadableStream<Uint8Array> }> {
  const reader = source.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let restBytes: Uint8Array = new Uint8Array(0);
  let lineComplete = false;

  while (!lineComplete) {
    const result = await reader.read();
    if (result.done) {
      throw new Error('beacon handshake: stream ended before handshake line');
    }
    // Hard cap: a peer that drips bytes with no newline is doing memory-DoS, not talking.
    total += result.value.length;
    if (total > HANDSHAKE_MAX_BYTES) {
      throw new Error(`beacon handshake: exceeds ${HANDSHAKE_MAX_BYTES} byte cap — refusing`);
    }
    const idx = result.value.indexOf(0x0a);
    if (idx !== -1) {
      chunks.push(result.value.slice(0, idx));
      restBytes = result.value.slice(idx + 1);
      lineComplete = true;
      break;
    }
    chunks.push(result.value);
  }

  // `chunks` is the complete handshake line (newline excluded by the split above).
  const handshake = JSON.parse(new TextDecoder().decode(concat(chunks))) as BeaconHandshake;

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
