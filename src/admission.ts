// 1. Relative path: src/admission.ts
// 2. Description: Admission key layer (D-203) — per-device keys, verifier-only storage, silent rejection.
// 3. Expects: Device keys minted offline (D-204, GPU box); presentation arrives over the noise-encrypted transport.
// 4. Provides: mintDeviceKey, verifierOf, AdmissionRegistry (admit/revoke/snapshot/fromRecord) — plaintext keys never stored.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { checkConnection, type BeaconGate, type GateVerdict } from './gate.js';

export interface DeviceVerifier {
  readonly deviceId: string;
  /** sha256 hex of the device key — the ONLY form kept at rest (D-203). */
  readonly verifier: string;
}

/** Derives the at-rest verifier for a presented key. */
export function verifierOf(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** Mints a 32-byte device key (base64) + its verifier. Run on the GPU box; distribute key out-of-band (D-204). */
export function mintDeviceKey(deviceId: string): { deviceId: string; key: string; verifier: string } {
  const key = randomBytes(32).toString('base64');
  return { deviceId, key, verifier: verifierOf(key) };
}

/** Fixed decoy compared against on unknown devices, so unknown and known cost the same (no timing distinguisher). */
const DUMMY_VERIFIER = verifierOf('dummy');

export class AdmissionRegistry {
  readonly #verifiers: Map<string, string>;

  constructor(verifiers: readonly DeviceVerifier[]) {
    this.#verifiers = new Map(verifiers.map((v) => [v.deviceId, v.verifier]));
  }

  static fromRecord(record: readonly DeviceVerifier[]): AdmissionRegistry {
    return new AdmissionRegistry(record);
  }

  /** Constant-time admission for known devices: hash the presentation, compare against the stored verifier. Unknown devices get the same hash + timingSafeEqual against a fixed dummy, then a bare false — no timing distinguisher. */
  admit(deviceId: string, presentedKey: string): boolean {
    const stored = this.#verifiers.get(deviceId);
    if (stored === undefined) {
      const presented = Buffer.from(verifierOf(presentedKey), 'hex');
      const expected = Buffer.from(DUMMY_VERIFIER, 'hex');
      timingSafeEqual(presented, expected);
      return false;
    }
    const presented = Buffer.from(verifierOf(presentedKey), 'hex');
    const expected = Buffer.from(stored, 'hex');
    return presented.length === expected.length && timingSafeEqual(presented, expected);
  }

  /** Revocation = drop the verifier; the device becomes silently unknown (D-205/D-209). */
  revoke(deviceId: string): void {
    this.#verifiers.delete(deviceId);
  }

  /** At-rest state for persistence — verifiers only, by construction. */
  snapshot(): readonly DeviceVerifier[] {
    return [...this.#verifiers].map(([deviceId, verifier]) => ({ deviceId, verifier }));
  }
}

/**
 * Admission = gate verdict AND key verdict (both must pass; keys are an ADDITIONAL
 * door, never a replacement for swarm trust — D-203). No registry configured =
 * gate verdict only (back-compat). `target`, when given, is admission-checked
 * against the gate like the requestor — the beacon dials only trusted swarm
 * members (D-212, audit #3).
 */
export function checkAdmission(
  registry: AdmissionRegistry | undefined,
  gate: BeaconGate,
  peerSwarmId: string | undefined,
  peerId: string,
  presentedKey?: string,
  target?: string,
): GateVerdict {
  const gateVerdict = checkConnection(gate, peerSwarmId, peerId);
  if (!gateVerdict.admitted) return gateVerdict;
  // D-212: the beacon dials only trusted swarm members — the target is admission-checked
  // like the requestor, before any dial exists.
  if (target !== undefined && !gate.isTrustedPeer(target)) {
    return { admitted: false, reason: 'untrusted-target' };
  }
  if (registry === undefined) return { admitted: true, reason: '' };
  if (presentedKey === undefined || !registry.admit(peerId, presentedKey)) {
    return { admitted: false, reason: 'unknown-key' };
  }
  return { admitted: true, reason: '' };
}

/** Per-device concurrent-connection budget (D-208) — the gateway UsageRecord pattern, applied to admission. */
export class DeviceBudgets {
  readonly #max: number;
  readonly #held: Map<string, number> = new Map();

  constructor(maxConcurrentPerDevice: number) {
    this.#max = maxConcurrentPerDevice;
  }

  tryAcquire(deviceId: string): boolean {
    const held = this.#held.get(deviceId) ?? 0;
    if (held >= this.#max) return false;
    this.#held.set(deviceId, held + 1);
    return true;
  }

  release(deviceId: string): void {
    const held = this.#held.get(deviceId) ?? 0;
    if (held <= 1) this.#held.delete(deviceId);
    else this.#held.set(deviceId, held - 1);
  }
}
