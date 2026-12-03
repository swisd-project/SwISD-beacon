// 1. Relative path: src/tunnel.ts
// 2. Description: E2E mTLS posture — D-202, the content-cipher gate. Wraps a beacon Duplex in an
//                AES-256-GCM (AEAD) content-cipher tunnel at the endpoint, so the beacon sees
//                ciphertext only. A compromise of the beacon yields ciphertext only (D-201/D-202).
// 3. Expects: The beacon's raw Duplex (src/relay.ts) and a 32-byte shared content key.
// 4. Provides: wrapTunnel — a Duplex (the app's plaintext side) over the beacon duplex; the beacon
//             pipes the ciphertext frames untouched, `pipeStreams` law unchanged, no content handling
//             added at the beacon (BACKLOG L52). The real-TLS-over-network mTLS is D-210-deferred
//             to deployment; this is its unit gate.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import type { Duplex } from './relay.js';

const ALGO = 'aes-256-gcm';
const KEY_LEN = 32; // 256-bit key
const NONCE_LEN = 12; // 96-bit nonce (GCM's textbook size)
const TAG_LEN = 16; // 128-bit GCM auth tag
const MAX_FRAME = 0x7fffffff; // 4-byte length-prefix cap (per-chunk)

/**
 * A content-cipher tunnel: the endpoint's job (not the beacon's). The app writes plaintext onto
 * the returned Duplex; each write is sealed into one AEAD frame and pushed onto the beacon duplex.
 * Frames read from the beacon duplex are opened and the plaintext delivered back.
 *
 * The beacon sees only the frames — nonce + ciphertext, both random-looking — and the plaintext
 * never appears on the wire (D-201/D-202: a beacon compromise yields ciphertext only). The beacon
 * pipes these frames untouched: `pipeStreams` is ciphertext-only, backpressure-native, and UNCHANGED;
 * the tunnel adds no content handling at the beacon, only at the endpoint (BACKLOG L52).
 *
 * Frame (wire) = [4-byte big-endian bodyLen][12-byte nonce][ciphertext + 16-byte GCM tag],
 * where bodyLen = NONCE_LEN + ciphertext.length. The 4-byte length tells the reader where a frame
 * ends so a frame boundary is never guessed; nonce + ciphertext carry no plaintext.
 */
export function wrapTunnel(beacon: Duplex, key: Uint8Array): Duplex {
  if (key.length !== KEY_LEN) {
    throw new Error(`content-cipher tunnel: key must be ${KEY_LEN} bytes (AES-256), got ${key.length}`);
  }

  // ENCRYPT (app plaintext -> beacon wire): each write becomes one AEAD frame.
  const encoder = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(encryptFrame(key, chunk));
    },
  });
  // DECRYPT (beacon wire -> app plaintext): accumulate frames, open each, deliver the plaintext.
  const decoder = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(openFrame(key, chunk));
    },
  });

  // The beacon is a web-stream Duplex; both directions are backpressure-native (one writer/reader
  // each), never buffering the payload ahead of demand — the same pull discipline relay.ts keeps.
  void pipeWeb(encoder.readable, beacon.writable);
  void pipeWeb(beacon.readable, decoder.writable);

  return {
    readable: decoder.readable,
    writable: encoder.writable,
    // A dead app side tears the transport down — RST-style, like relay's pipe — never a clean close.
    abort(reason?: unknown): void {
      beacon.abort?.(reason);
    },
  };
}

/** One AEAD frame: a fresh random nonce + AES-256-GCM ciphertext + tag, length-prefixed. */
function encryptFrame(key: Uint8Array, plaintext: Uint8Array): Uint8Array {
  if (plaintext.length > MAX_FRAME) {
    throw new Error(`content-cipher tunnel: chunk exceeds ${MAX_FRAME} bytes`);
  }
  const nonce = randomBytes(NONCE_LEN);
  const cipher = createCipheriv(ALGO, key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const bodyLen = NONCE_LEN + ciphertext.length;
  const frame = new Uint8Array(4 + bodyLen);
  frame[0] = (bodyLen >> 24) & 0xff;
  frame[1] = (bodyLen >> 16) & 0xff;
  frame[2] = (bodyLen >> 8) & 0xff;
  frame[3] = bodyLen & 0xff;
  frame.set(nonce, 4);
  frame.set(ciphertext, 4 + NONCE_LEN);
  return frame;
}

/**
 * Open one frame: split nonce + ciphertext, verify the GCM tag, return the plaintext.
 * A tampered or wrong-key frame throws — a beacon compromise surfaces as a decrypt failure, not a
 * plaintext leak.
 */
function openFrame(key: Uint8Array, frame: Uint8Array): Uint8Array {
  if (frame.length < 4 + NONCE_LEN + TAG_LEN) {
    throw new Error('content-cipher tunnel: malformed frame');
  }
  const bodyLen = (frame[0] << 24) | (frame[1] << 16) | (frame[2] << 8) | frame[3];
  if (bodyLen !== frame.length - 4) {
    throw new Error('content-cipher tunnel: frame length mismatch');
  }
  const nonce = frame.subarray(4, 4 + NONCE_LEN);
  const ciphertext = frame.subarray(4 + NONCE_LEN);
  const decipher = createDecipheriv(ALGO, key, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - TAG_LEN));
  const ciphertextBody = ciphertext.subarray(0, ciphertext.length - TAG_LEN);
  return Buffer.concat([decipher.update(ciphertextBody), decipher.final()]);
}

/** Backpressure-native web-stream pipe (one reader, one writer) — the same discipline relay.ts keeps. */
async function pipeWeb(from: ReadableStream<Uint8Array>, to: WritableStream<Uint8Array>): Promise<void> {
  const reader = from.getReader();
  const writer = to.getWriter();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writer.write(value);
    }
    await writer.close();
  } catch (err) {
    try {
      await writer.abort(err instanceof Error ? err : new Error(String(err)));
    } catch {
      /* already torn down */
    }
  } finally {
    reader.releaseLock();
  }
}
