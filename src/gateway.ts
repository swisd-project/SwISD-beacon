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
