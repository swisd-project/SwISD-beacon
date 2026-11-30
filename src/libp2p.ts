// 1. Relative path: src/libp2p.ts
// 2. Description: The beacon's libp2p v3 transport binding — a real beacon node for LAN and online p2p.
// 3. Expects: A BeaconGate (trusted swarm) and a mode ('relay' | 'gateway'). libp2p v3 MessageStream API.
// 4. Provides: A libp2p node advertising over mDNS, serving the beacon relay protocol with a
//              newline-JSON handshake, gate admission, and ciphertext-only piping.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { createHash } from 'node:crypto';
import { createLibp2p, type Libp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { mdns } from '@libp2p/mdns';
import { noise } from '@chainsafe/libp2p-noise';
import { yamux } from '@chainsafe/libp2p-yamux';
import { peerIdFromString } from '@libp2p/peer-id';
import type { Stream, MessageStream } from '@libp2p/interface';
import { assertGateReady, type BeaconGate } from './gate.js';
import { checkConnection } from './gate.js';
import { checkAdmission, DeviceBudgets, type AdmissionRegistry } from './admission.js';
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
  /** D-213: deadline for reading the newline-JSON handshake. Default 10s. */
  readonly handshakeTimeoutMs?: number;
  /** D-213: deadline for dialing the target peer. Default 10s. */
  readonly dialTimeoutMs?: number;
  /** D-208: per-device concurrent-connection budget. Absent = unlimited (back-compat). */
  readonly budgets?: DeviceBudgets;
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

/**
 * Adapts a libp2p v3 MessageStream to the transport-agnostic Duplex contract.
 * D-216: pull-based — each consumer read performs exactly ONE iterator.next();
 * the transport is never read ahead of demand, so a stalled consumer applies
 * true backpressure (no unbounded controller buffering).
 */
export function messageStreamToDuplex(stream: MessageStream): Duplex {
  const iterator = stream[Symbol.asyncIterator]();
  // highWaterMark 0: pull fires ONLY on consumer demand — exactly one
  // iterator.next() per read, no speculative transport reads (D-216).
  const readable = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await iterator.next();
          if (done) controller.close();
          else controller.enqueue(value instanceof Uint8Array ? value : value.subarray());
        } catch (err) {
          controller.error(err);
        }
      },
      cancel(reason) {
        // Consumer walked away: tear the transport down — never keep it pumping into the void.
        // iterator.return may be absent (undefined) or return a Promise that can reject;
        // a rejected return must not surface as an unhandled rejection — abort instead.
        try {
          void iterator.return?.(undefined)?.catch?.(() =>
            stream.abort(reason instanceof Error ? reason : new Error(String(reason))),
          );
        } catch {
          stream.abort(reason instanceof Error ? reason : new Error(String(reason)));
        }
      },
    },
    { highWaterMark: 0 },
  );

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
    streamMuxers: [yamux({ maxInboundStreams: 64, maxOutboundStreams: 64 })],
    peerDiscovery: config.lan ? [mdns()] : [],
    // D-213 connection caps. NOTE (verified against libp2p 3.3.9 ConnectionManagerInit):
    // this version has NO minConnections / maxIncomingConnections / maxIncomingPerPeer —
    // the caps that exist are maxConnections, inboundConnectionThreshold and
    // maxIncomingPendingConnections. They are used here.
    connectionManager: {
      maxConnections: 64,
      inboundConnectionThreshold: 5,
      maxIncomingPendingConnections: 10,
    },
  });

  node.handle(BEACON_PROTOCOL, (stream, connection) => {
    void handleBeaconStream(stream, connection.remotePeer.toString(), config).catch((err) => {
      // D-214 log hygiene: fixed string + error-name + sha256 digest only —
      // raw attacker-influenced error text never enters the journal.
      logHandlerFailure(err);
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
  const { handshake, rest } = await readHandshakeWithTimeout(streamDuplex.readable, config.handshakeTimeoutMs);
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

  // D-212 (mode-agnostic): the dial target must be gate-trusted, not just dialable.
  // Relay mode checks this inside checkAdmission; gateway mode's admit() does NOT,
  // so a device in the ACL could turn the beacon into a laundering dial toward a
  // stranger. Enforce it for both modes before any dial is attempted — and before
  // the budget slot is taken, so a refused target never leaks a slot.
  if (!config.gate.isTrustedPeer(handshake.target)) {
    stream.abort(new Error('refused'));
    return;
  }

  // D-208: per-device connection budget — over budget is refused with the same
  // silent nonexistence as any other refusal.
  if (config.budgets && !config.budgets.tryAcquire(requestorPeerId)) {
    stream.abort(new Error('refused'));
    return;
  }

  // D-208: the requestor holds a budget slot from here on — every path below
  // releases exactly once: dial/setup failure via catch (rethrown for the
  // handler's silent-abort path), success via the pipes' settlement.
  try {
    const targetPeer = peerIdFromString(handshake.target);
    const targetDuplex = await withDialTimeout(() => config.gate.dialTarget(targetPeer.toString()), config.dialTimeoutMs);

    // The remainder of the requestor stream flows to the target and back — ciphertext only.
    // S4 KNOWN STUB: in gateway mode `outcome.record` is created above but NEVER accounted —
    // this pipe bypasses gateway.account()/close() entirely. See Gateway class doc for the
    // wake-up conditions. Do not enable gateway mode until S4 is landed.
    const piped = Promise.allSettled([
      pipeDuplex({ readable: rest, writable: targetDuplex.writable }, targetDuplex),
      pipeDuplex(targetDuplex, streamDuplex),
    ]);
    void piped.finally(() => config.budgets?.release(requestorPeerId));
  } catch (err) {
    config.budgets?.release(requestorPeerId);
    throw err;
  }
}

/**
 * D-214 log hygiene: the journal carries a fixed string, the error NAME, and a
 * 12-hex sha256 digest of the message — never attacker-controlled bytes.
 * Refusals are silent (handled by the admission path); this is only for
 * UNEXPECTED handler failures.
 */
export function logHandlerFailure(err: unknown): void {
  const name = err instanceof Error ? err.name : 'Error';
  const msg = err instanceof Error ? err.message : String(err);
  const digest = createHash('sha256').update(msg).digest('hex').slice(0, 12);
  console.error(`[beacon] handler failed: ${name} sha256:${digest}`);
}

export const HANDSHAKE_DEFAULT_TIMEOUT_MS = 10_000;
export const DIAL_DEFAULT_TIMEOUT_MS = 10_000;

/** readHandshake raced against a deadline — timeout rejects with a silent-nonexistence-safe error (D-213). */
export function readHandshakeWithTimeout(
  source: ReadableStream<Uint8Array>,
  timeoutMs: number = HANDSHAKE_DEFAULT_TIMEOUT_MS,
): Promise<{ handshake: BeaconHandshake; rest: ReadableStream<Uint8Array> }> {
  return readHandshake(source, timeoutMs);
}

/** dialTarget raced against a deadline (D-213). */
export async function withDialTimeout<T>(
  dial: () => Promise<T>,
  timeoutMs: number = DIAL_DEFAULT_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`beacon dial timeout (${timeoutMs}ms)`)), timeoutMs);
  });
  try {
    return await Promise.race([dial(), deadline]);
  } finally {
    // Do not hold the event loop open after settlement.
    clearTimeout(timer);
  }
}

/** Max handshake line: 4 KB is generous for swarmId + peerId + target. Beyond it = hostile, dropped. */
const HANDSHAKE_MAX_BYTES = 4096;

/**
 * Reads bytes until the first newline (≤ HANDSHAKE_MAX_BYTES); returns the handshake JSON and a stream of the remainder.
 * NOTE: readHandshakeWithTimeout is the production entry (deadline-aware); call it instead of this directly.
 * When timeoutMs is set (D-213), the WHOLE handshake read is raced against one deadline; on expiry the
 * reader is cancelled so a slow-drip peer cannot keep the pump alive after the promise has rejected.
 */
export async function readHandshake(source: ReadableStream<Uint8Array>, timeoutMs?: number): Promise<{ handshake: BeaconHandshake; rest: ReadableStream<Uint8Array> }> {
  const reader = source.getReader();
  let deadline: Promise<never> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs !== undefined) {
    deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`beacon handshake timeout (${timeoutMs}ms)`)), timeoutMs);
    });
  }

  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let restBytes: Uint8Array = new Uint8Array(0);
    let lineComplete = false;

    while (!lineComplete) {
      const result = await (deadline
        ? Promise.race([reader.read(), deadline]).catch((err) => {
            // Tear the stream down: a cancelled read settles the pending read so the
            // slow-drip pump cannot outlive the rejected handshake.
            void reader.cancel(err instanceof Error ? err : new Error(String(err)));
            throw err;
          })
        : reader.read());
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

    // D-216: pull-based bridge over the SAME reader — each consumer pull performs
    // exactly one reader.read(); no speculative pump runs ahead of demand.
    const rest = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          if (restBytes.length > 0) controller.enqueue(restBytes);
        },
        pull(controller) {
          reader
            .read()
            .then((r) => {
              if (r.done) controller.close();
              else controller.enqueue(r.value);
            }, (err) => controller.error(err))
            .catch(() => {
              // A read rejection after cancel (or an enqueue-after-cancel throw)
              // must not surface as an unhandled rejection.
            });
        },
        cancel() {
          // Consumer walked away: release the half-open transport reader.
          void reader.cancel().catch(() => {});
        },
      },
      // D-216: pull fires only on demand — no speculative transport reads.
      { highWaterMark: 0 },
    );

    return { handshake, rest };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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
