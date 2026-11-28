// 1. Relative path: src/config.ts
// 2. Description: Beacon config file — load, validate, default. The swarm ID gate in file form.
// 3. Expects: A JSON config (see DEFAULT_CONFIG); strict validation, hard errors never silent fixes.
// 4. Provides: BeaconConfig shape, loadConfig(), DEFAULT_CONFIG.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { readFileSync } from 'node:fs';

/** Real libp2p peer IDs: base58btc, RSA start 'Qm…' (46 chars), Ed25519 start '12D3KooW…' (52 chars). */
const PEER_ID_PATTERN = /^(Qm|12D3KooW)[1-9A-HJ-NP-Za-km-z]+$/;

/**
 * Standalone beacon config.
 * `trustedPeers` is the standalone trust source: the gate admits exactly these peer IDs.
 * A live TrustRegistry (13_swisd-network) can replace it later — the gate takes a predicate.
 */
export interface BeaconConfig {
  /** Ledger-derived swarm ID — core gospel D-001 format: 0x + 64 hex digits. */
  readonly swarmId: string;
  /** 'relay' (default, ciphertext-only) | 'gateway' (flag mode: terminate + ACL + accounting). */
  readonly mode: 'relay' | 'gateway';
  /** TCP port the beacon listens on. */
  readonly listenPort: number;
  /** Peer IDs admitted by the gate (relay trust + gateway ACL). */
  readonly trustedPeers: readonly string[];
  /** mDNS LAN advertise — default OFF (silent nonexistence to strangers). */
  readonly lan: boolean;
}

export const SWARM_ID_PATTERN = /^0x[0-9a-f]{64}$/;

export const DEFAULT_CONFIG: BeaconConfig = {
  swarmId: '',
  mode: 'relay',
  listenPort: 4411,
  trustedPeers: [],
  lan: false,
};

const MODES = ['relay', 'gateway'] as const;

/** Validates any parsed config object; throws with a surgical message on the first violation. */
export function validateConfig(raw: unknown): BeaconConfig {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('beacon config: expected a JSON object');
  }
  const c = raw as Record<string, unknown>;
  if (typeof c.swarmId !== 'string' || !SWARM_ID_PATTERN.test(c.swarmId)) {
    throw new Error('beacon config: swarmId must be 0x + 64 hex digits (core gospel D-001) — no trusted swarm, no beacon');
  }
  if (c.mode !== undefined && !MODES.includes(c.mode as (typeof MODES)[number])) {
    throw new Error(`beacon config: mode must be one of ${MODES.join(', ')}`);
  }
  const port = c.listenPort;
  if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error('beacon config: listenPort must be an integer 1–65535');
  }
  if (c.trustedPeers !== undefined && (!Array.isArray(c.trustedPeers) || c.trustedPeers.some((p) => typeof p !== 'string'))) {
    throw new Error('beacon config: trustedPeers must be an array of peer ID strings');
  }
  if (c.trustedPeers !== undefined && !c.trustedPeers.every((p) => PEER_ID_PATTERN.test(p))) {
    throw new Error('beacon config: trustedPeers contains malformed peer IDs — expected base58 peer IDs (Qm… or 12D3KooW…)');
  }
  if (c.trustedPeers !== undefined && c.trustedPeers.length === 0) {
    throw new Error('beacon config: trustedPeers is empty — nobody would be admitted, the beacon would be dead weight');
  }
  return {
    swarmId: c.swarmId,
    mode: (c.mode as BeaconConfig['mode']) ?? DEFAULT_CONFIG.mode,
    listenPort: (c.listenPort as number) ?? DEFAULT_CONFIG.listenPort,
    trustedPeers: (c.trustedPeers as string[]) ?? DEFAULT_CONFIG.trustedPeers,
    lan: typeof c.lan === 'boolean' ? c.lan : DEFAULT_CONFIG.lan,
  };
}

/** Loads and validates a config file; unknown file = hard error, never a silent default boot. */
export function loadConfig(path: string): BeaconConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`beacon config: cannot read ${path} — run \`swisd-beacon setup\` first (${(err as Error).message})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`beacon config: ${path} is not valid JSON — ${(err as Error).message}`);
  }
  return validateConfig(parsed);
}
