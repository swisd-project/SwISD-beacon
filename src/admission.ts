// 1. Relative path: src/admission.ts
// 2. Description: Admission key layer (D-203) — per-device keys, verifier-only storage, silent rejection.
// 3. Expects: Device keys minted offline (D-204, GPU box); presentation arrives over the noise-encrypted transport.
// 4. Provides: mintDeviceKey, verifierOf, AdmissionRegistry (admit/revoke/snapshot/fromRecord) — plaintext keys never stored.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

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

export class AdmissionRegistry {
  readonly #verifiers: Map<string, string>;

  constructor(verifiers: readonly DeviceVerifier[]) {
    this.#verifiers = new Map(verifiers.map((v) => [v.deviceId, v.verifier]));
  }

  static fromRecord(record: readonly DeviceVerifier[]): AdmissionRegistry {
    return new AdmissionRegistry(record);
  }

  /** Constant-time admission: hash the presentation, compare against the stored verifier. */
  admit(deviceId: string, presentedKey: string): boolean {
    const stored = this.#verifiers.get(deviceId);
    if (stored === undefined) return false;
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
