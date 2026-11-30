// 1. Relative path: src/relay.ts
// 2. Description: Dumb relay mode — the beacon pipes bytes between two endpoints and never terminates encryption.
// 3. Expects: A BeaconGate and a duplex connection factory (transport-agnostic for testability).
// 4. Provides: Ciphertext-only stream forwarding with gate admission and backpressure-native piping.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { checkConnection, type BeaconGate } from './gate.js';

/** Minimal duplex contract so relay logic is transport-agnostic (libp2p streams, TCP sockets, in-memory pipes). */
export interface Duplex {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  /** Optional RST-style abort when the transport supports it (libp2p streams do; TCP sockets do). */
  abort?(reason?: unknown): void;
}

/** Opens a connection to the target on the beacon's transport. */
export type DialFn = (target: string) => Promise<Duplex>;

export interface RelayRequest {
  /** Swarm ID presented by the requesting side — must match the gate or the request never existed. */
  readonly requestorSwarmId?: string;
  readonly requestorPeerId: string;
  /** Which endpoint the requestor wants to reach (peer ID or multiaddr). */
  readonly target: string;
}

export interface RelayOutcome {
  readonly relayed: boolean;
  /** Always populated when relayed === false. */
  readonly reason: string;
}

/**
 * Relay one connection: admit via the gate, dial the target, pipe both directions.
 * The beacon NEVER reads, buffers, or inspects payload bytes — pipe() moves ciphertext.
 */
export async function relayConnection(
  gate: BeaconGate,
  dial: DialFn,
  request: RelayRequest,
  requestorConnection: Duplex,
): Promise<RelayOutcome> {
  const verdict = checkConnection(gate, request.requestorSwarmId, request.requestorPeerId);
  if (!verdict.admitted) {
    // Silent nonexistence: RST-style abort when the transport supports it, never a clean close.
    if (requestorConnection.abort) {
      requestorConnection.abort(new Error('refused'));
    } else {
      void requestorConnection.writable.close();
    }
    return { relayed: false, reason: verdict.reason };
  }

  // D-212: the dial target must be gate-trusted, not just dialable — a trusted
  // requestor must not turn the beacon into a laundering dial toward strangers.
  if (!gate.isTrustedPeer(request.target)) {
    if (requestorConnection.abort) {
      // Silent nonexistence: RST-style, never a clean close.
      requestorConnection.abort(new Error('refused'));
    } else {
      void requestorConnection.writable.close();
    }
    return { relayed: false, reason: 'untrusted-target' };
  }

  const targetConnection = await dial(request.target);
  void pipeStreams(requestorConnection, targetConnection);
  return { relayed: true, reason: '' };
}

/** Bidirectional pipe — backpressure native, zero inspection. */
export function pipeStreams(a: Duplex, b: Duplex): Promise<void> {
  const a2b = pipeDuplex(a, b);
  const b2a = pipeDuplex(b, a);
  return Promise.allSettled([a2b, b2a]).then(() => undefined);
}

/** One-directional pipe with backpressure and zero inspection. */
export async function pipeDuplex(from: Duplex, to: Duplex): Promise<void> {
  const reader = from.readable.getReader();
  const writer = to.writable.getWriter();
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      await writer.write(result.value);
    }
    await writer.close();
  } catch (err) {
    try { await writer.abort(err instanceof Error ? err : new Error(String(err))); } catch { /* connection already dead */ }
  } finally {
    reader.releaseLock();
  }
}
