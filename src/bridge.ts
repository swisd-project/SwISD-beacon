// 1. Relative path: src/bridge.ts
// 2. Description: The end-device transport shim (pi-side) — bridges a beacon Duplex to a local HTTP upstream (the LLM).
// 3. Expects: A beacon Duplex (from src/client.ts connect()) and the local LLM's host:port.
// 4. Provides: pipeBeaconToLlm — a raw TCP↔duplex bridge that carries opencode's HTTP bytes to the local LLM and back.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { createConnection, type Socket } from 'node:net';
import { Readable, Writable } from 'node:stream';
import { pipeStreams, type Duplex } from './relay.js';

/** The local LLM upstream (OpenAI-compatible llama-server / vLLM) on the same host as this shim. */
export interface LlmUpstream {
  /** Host the LLM listens on — typically 127.0.0.1. */
  readonly host: string;
  /** Port the LLM listens on — typically 8000. */
  readonly port: number;
}

/**
 * Opens a TCP connection to the local LLM and adapts the socket to the transport-agnostic Duplex contract.
 * The LLM is an HTTP server, so raw HTTP bytes written onto this duplex are a valid request — no framing here.
 */
export function connectLlm(llm: LlmUpstream): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: llm.host, port: llm.port });
    socket.once('connect', () => resolve(socketToDuplex(socket)));
    socket.once('error', (err) => reject(err));
  });
}

/** Adapts a net.Socket to a Duplex. A net.Socket is a node Duplex — toWeb() turns it into the web-stream Duplex contract. */
export function socketToDuplex(socket: Socket): Duplex {
  return {
    readable: Readable.toWeb(socket) as ReadableStream<Uint8Array>,
    writable: Writable.toWeb(socket) as WritableStream<Uint8Array>,
    abort(reason?: unknown): void {
      socket.destroy(reason instanceof Error ? reason : undefined);
    },
  };
}

/**
 * The end-device transport shim — the piece that makes opencode work two-way over the beacon.
 *
 * The beacon is a raw byte-pipe (moves Uint8Array, no message framing — relay.ts). This shim is where
 * HTTP framing lives: the beacon never sees it. opencode's HTTP request bytes ride the duplex verbatim
 * (Content-Length framed by opencode, per the chosen raw-HTTP framing); this forwards them to the local
 * LLM at host:port and pipes the HTTP response — including SSE streaming — back on the duplex.
 *
 * Topology: device (opencode) → beacon → this shim (pi) → local LLM → pi → beacon → device.
 *
 * D-216: pipeStreams is backpressure-native — it moves bytes pull-based, never buffering the payload.
 * D-202: encryption is the endpoints' job (end-to-end TLS/mTLS between the dev machine and the pi-side
 * endpoint); the beacon is ciphertext-only passthrough. A TLS wrap here is a clearly-scoped follow-up,
 * NOT bundled — this skeleton is plaintext over the beacon, honest about the gap.
 */
export async function pipeBeaconToLlm(
  beaconDuplex: Duplex,
  llm: LlmUpstream,
  log?: (msg: string) => void,
): Promise<void> {
  const llmDuplex = await connectLlm(llm);
  // Bidirectional, backpressure-native, zero inspection: the beacon's bytes ARE the request, the
  // LLM's bytes ARE the response. A dead side tears the other down (pipeDuplex's abort path).
  try {
    await pipeStreams(beaconDuplex, llmDuplex);
  } finally {
    // When the beacon side goes away, close the LLM socket too — otherwise an open socket keeps
    // the http.Server from draining and the whole node hangs. RST-style abort, never a clean close.
    llmDuplex.abort?.(new Error('beacon duplex closed'));
  }
}
