// 1. Relative path: src/gateway.ts
// 2. Description: Gateway mode (flag-gated) — the beacon terminates, validates trust, and re-encrypts to the other side.
// 3. Expects: A BeaconGate, an access-control list, and a connection factory.
// 4. Provides: Per-device ACL enforcement, usage accounting, and payload inspection that dumb relay mode forbids.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import type { BeaconGate } from './gate.js';

export interface GatewayAcl {
  /** Device peer IDs explicitly allowed through the gateway. Empty set = nobody. */
  readonly allowedDevices: ReadonlySet<string>;
}

export interface GatewayPolicy {
  readonly acl: GatewayAcl;
}

/** One accounting record per relayed connection. */
export interface UsageRecord {
  readonly deviceId: string;
  readonly target: string;
  readonly startedAt: number;
  bytesRelayed: number;
  endedAt: number | null;
}

export interface GatewayOutcome {
  readonly admitted: boolean;
  readonly reason: string;
  /** Accounting handle; null when not admitted. */
  readonly record: UsageRecord | null;
}

/**
 * Gateway mode (flag-gated) — terminate, validate trust, re-encrypt, per-device ACLs, usage accounting.
 *
 * KNOWN STUB — S4, deferred by owner decision (maximum-security posture = relay mode).
 * WHY deferred: (1) gateway mode is OFF in current deployments, and the dumb relay is
 * forbidden from byte inspection by its own law — accounting can't honestly exist there;
 * (2) the fix is design work, not a patch — a per-chunk counting hook through the pipe
 * plus record lifecycle on every exit path (close AND error/abort); (3) a stub reporting
 * "0 bytes relayed, never ended" misleads incident response more than no telemetry would.
 *
 * IT BECOMES REAL WORK the moment ANY of these holds:
 *  1. A named deployment requires gateway mode (terminating beacon, per-device ACLs) —
 *     then S4 is a prerequisite, not an improvement.
 *  2. Gateway usage must be metered or billed (usage accounting becomes a product term).
 *  3. Incident-response policy requires per-connection telemetry on the terminating path.
 *  4. A live TrustRegistry replaces the config allowlist AND gateway ACLs move to it —
 *     touching this surface anyway is the cheapest moment to land S4.
 *
 * Until then: relay mode only. Do not enable gateway mode in any config.
 */
export class Gateway {
  private readonly records: UsageRecord[] = [];

  constructor(
    private readonly gate: BeaconGate,
    private readonly policy: GatewayPolicy,
  ) {}

  /** Admits a device: the swarm-ID gate applies, device trust comes from the ACL. */
  public admit(deviceId: string, deviceSwarmId: string | undefined, target: string): GatewayOutcome {
    if (deviceSwarmId !== this.gate.swarmId) {
      return { admitted: false, reason: 'unknown-swarm', record: null };
    }
    if (!this.policy.acl.allowedDevices.has(deviceId)) {
      return { admitted: false, reason: 'device-not-in-acl', record: null };
    }
    const record: UsageRecord = {
      deviceId,
      target,
      startedAt: Date.now(),
      bytesRelayed: 0,
      endedAt: null,
    };
    this.records.push(record);
    return { admitted: true, reason: '', record };
  }

  // KNOWN STUB — S4 (see the class doc above for the wake-up conditions).
  // account()/close() below are correct in isolation and TESTED in isolation, but
  // NOTHING calls them from a live pipe: libp2p.ts hands the admitted stream to
  // pipeDuplex() directly, so every UsageRecord stays at 0 bytes with endedAt
  // never set. Gateway mode must stay OFF until this is real work — a stub that
  // reports "0 bytes, never ended" is worse than no telemetry during an incident.

  /** Accounting: call on every chunk moved through the gateway (gateway mode inspects; relay mode never does). */
  public account(record: UsageRecord, bytes: number): void {
    record.bytesRelayed += bytes;
  }

  public close(record: UsageRecord): void {
    if (record.endedAt === null) {
      record.endedAt = Date.now();
    }
  }

  public getUsage(): ReadonlyArray<UsageRecord> {
    return this.records;
  }
}
