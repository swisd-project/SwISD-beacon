<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/specs/beacon-hardening-plan-2026-11-28.md
- Description: Implementation plan for the beacon hardening spec (beacon-hardening-design-2026-11-28.md), bite-sized TDD tasks.
- Input: The approved hardening spec; D-201…D-210 in GOSPEL.md; current beacon src (gate/relay/libp2p/config/boot).
- Output: Task-by-task implementation; executed via subagent-driven-development or executing-plans.
- Provides: Exact files, code, commands, and expected outcomes for every task.
-->

# Beacon Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use subagent-driven-development (recommended) or
> executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Harden the beacon for public-edge deployment beside the SwISD website: admission keys (verifier-only storage), per-device budgets, listen scoping, signed-release boot gate, hardened systemd unit, deploy runbook.

**Architecture:** The public beacon stays an UNTRUSTED relay (D-201): it admits or drops connections by identity — never reads payload (D-202 keeps content E2E via endpoint mTLS, wired in the runbook, not in beacon code). Admission keys (D-203) work like API keys: the device presents its key over the noise-encrypted transport, the beacon stores only SHA-256 verifiers and compares constant-time — plaintext keys never at rest. Per-device budgets (D-208) cap concurrent relayed connections at admission. Boot refuses unsigned releases (D-207). The systemd unit (D-206) is a zero-capability sandbox; the listen host becomes configurable.

**Tech Stack:** Node 22+, node:crypto (sha256/hmac/timingSafeEqual), libp2p noise transport (existing), systemd, node:test + tsx (core gospel D-004).

**Task-to-law map:** B1→D-203/D-204 · B2→D-203/D-205 · B3→D-208 · B4→D-203/D-206 · B5→D-207 · B6→D-206 · B7→D-201/D-205/D-208 · B8→D-210 (deferred items recorded).

---

## Phase B-1 — beacon: admission key layer

### Task B1: Admission registry (verifiers only)

**Files:**
- Create: `12_SwISD-collection/SwISD-beacon/src/admission.ts`
- Test: `12_SwISD-collection/SwISD-beacon/test/admission.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// test/admission.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { AdmissionRegistry, mintDeviceKey, verifierOf } from '../src/admission.js';

test('mintDeviceKey returns 32-byte key as base64 + matching verifier', () => {
  const { deviceId, key, verifier } = mintDeviceKey('gpu-box');
  assert.equal(deviceId, 'gpu-box');
  assert.equal(Buffer.from(key, 'base64').length, 32);
  assert.equal(verifier, createHash('sha256').update(key, 'utf8').digest('hex'));
});

test('verifierOf is sha256 hex of the key', () => {
  assert.equal(verifierOf('any-key'), createHash('sha256').update('any-key', 'utf8').digest('hex'));
});

test('admit: valid key admitted, wrong key rejected, unknown device rejected', () => {
  const { deviceId, key, verifier } = mintDeviceKey('pi');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  assert.equal(reg.admit(deviceId, key), true);
  assert.equal(reg.admit(deviceId, 'wrong-key'), false);
  assert.equal(reg.admit('stranger', key), false);
  assert.equal(reg.admit('stranger', 'wrong'), false);
});

test('verifiers at rest are hashes — the registry never retains plaintext', () => {
  const { deviceId, key, verifier } = mintDeviceKey('dev');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const dump = JSON.stringify(reg.snapshot());
  assert.match(dump, new RegExp(verifier.slice(0, 12)));
  assert.ok(!dump.includes(key), 'plaintext key must not appear in registry state');
});

test('revoke: a revoked device is silently unknown', () => {
  const { deviceId, key, verifier } = mintDeviceKey('gone');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  assert.equal(reg.admit(deviceId, key), true);
  reg.revoke(deviceId);
  assert.equal(reg.admit(deviceId, key), false);
});

test('fromRecord round-trips snapshot() losslessly', () => {
  const { deviceId, key, verifier } = mintDeviceKey('a');
  const reg = AdmissionRegistry.fromRecord([{ deviceId, verifier }]);
  assert.equal(reg.admit(deviceId, key), true);
  assert.deepEqual(reg.snapshot(), [{ deviceId, verifier }]);
});
```

- [ ] **Step 2: Run it** — `npm test`; expect FAIL (module missing).

- [ ] **Step 3: Write minimal implementation** — `src/admission.ts`:

```ts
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
```

- [ ] **Step 4: Run it** — `npm test`; PASS (all suites).
- [ ] **Step 5: Commit** — `git add src/admission.ts test/admission.test.ts && git commit -m "Admission key registry: verifier-only storage, constant-time admit, revocation (D-203/D-204/D-209)"`

### Task B2: Handshake auth + relay-mode wiring

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/libp2p.ts` (BeaconHandshake, BeaconNodeConfig, handleBeaconStream)
- Modify: `12_SwISD-collection/SwISD-beacon/src/config.ts` (admission config)
- Test: `12_SwISD-collection/SwISD-beacon/test/handshake-admission.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// test/handshake-admission.test.ts
// Unit-level: admission verdict composition (registry + gate), no libp2p needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdmissionRegistry, mintDeviceKey } from '../src/admission.js';
import { checkAdmission } from '../src/admission.js';
import { checkConnection, type BeaconGate } from '../src/gate.js';

const gate: BeaconGate = {
  swarmId: '0x' + 'a'.repeat(64),
  isTrustedPeer: (id) => id === '12D3KooWTrustedPeerPlaceholder0000000000000000000000000000'.slice(0, 52),
  dialTarget: async () => { throw new Error('not used here'); },
};

test('checkAdmission: no registry configured = gate verdict only (back-compat)', () => {
  const verdict = checkAdmission(undefined, gate, '0x' + 'a'.repeat(64), 'peer-x');
  assert.deepEqual(verdict, checkConnection(gate, '0x' + 'a'.repeat(64), 'peer-x'));
});

test('checkAdmission: registry present + valid key + trusted peer = admitted', () => {
  const { deviceId, key, verifier } = mintDeviceKey('pi');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  // trusted peer id: registry keyed by deviceId — deviceId IS the connection peer id here
  const trustedGate: BeaconGate = { ...gate, isTrustedPeer: (id) => id === deviceId };
  const verdict = checkAdmission(reg, trustedGate, gate.swarmId, deviceId, key);
  assert.equal(verdict.admitted, true);
});

test('checkAdmission: valid key but gate-untrusted peer = untrusted-peer (gate law unchanged)', () => {
  const { deviceId, key, verifier } = mintDeviceKey('stranger');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const verdict = checkAdmission(reg, gate, gate.swarmId, deviceId, key);
  assert.deepEqual(verdict, { admitted: false, reason: 'untrusted-peer' });
});

test('checkAdmission: trusted peer, unknown key = unknown-key, silent', () => {
  const verdict = checkAdmission(new AdmissionRegistry([]), gate, gate.swarmId, 'pi', 'wrong');
  assert.deepEqual(verdict, { admitted: false, reason: 'unknown-key' });
});
```

- [ ] **Step 2: Run it** — `npm test`; FAIL (`checkAdmission` missing).

- [ ] **Step 3: Implement** — in `src/admission.ts` add:

```ts
import { checkConnection, type BeaconGate, type GateVerdict } from './gate.js';

/**
 * Admission = gate verdict AND key verdict (both must pass; keys are an ADDITIONAL
 * door, never a replacement for swarm trust — D-203). No registry configured =
 * gate verdict only (back-compat).
 */
export function checkAdmission(
  registry: AdmissionRegistry | undefined,
  gate: BeaconGate,
  peerSwarmId: string | undefined,
  peerId: string,
  presentedKey?: string,
): GateVerdict {
  const gateVerdict = checkConnection(gate, peerSwarmId, peerId);
  if (!gateVerdict.admitted) return gateVerdict;
  if (registry === undefined) return { admitted: true, reason: '' };
  if (presentedKey === undefined || !registry.admit(peerId, presentedKey)) {
    return { admitted: false, reason: 'unknown-key' };
  }
  return { admitted: true, reason: '' };
}
```

In `src/libp2p.ts`: extend the handshake and the config —

```ts
export interface BeaconHandshake {
  readonly swarmId: string;
  /** SELF-DECLARED, UNVERIFIED — never used for admission (identity is the connection's job). */
  readonly peerId: string;
  /** Target peer ID in the swarm (multiaddr dialing is a later extension). */
  readonly target: string;
  /** Admission key presentation (D-203). Present only when the beacon runs an admission registry. */
  readonly auth?: { readonly keyId: string; readonly key: string };
}
```

`BeaconNodeConfig` gains:

```ts
/** Optional admission registry — when present, connections must present a valid device key (D-203). */
readonly admission?: AdmissionRegistry;
```

And `handleBeaconStream` composes the verdict:

```ts
import { checkAdmission } from './admission.js';
// ...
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
  );
  admitted = verdict.admitted;
}
```

(Silent-abort path unchanged — `unknown-key` reuses the existing refusal branch; no new error channel, D-205.)

- [ ] **Step 4: Run it** — `npm test`; PASS.
- [ ] **Step 5: Commit** — `git add src/admission.ts src/libp2p.ts test/handshake-admission.test.ts && git commit -m "Handshake admission: gate AND key verdict, silent unknown-key (D-203/D-205)"`

### Task B3: Per-device connection budgets

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/admission.ts`
- Test: `12_SwISD-collection/SwISD-beacon/test/budgets.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// test/budgets.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeviceBudgets } from '../src/admission.js';

test('budgets: up to max concurrent admitted, then silently over budget', () => {
  const budgets = new DeviceBudgets(2);
  assert.equal(budgets.tryAcquire('pi'), true);
  assert.equal(budgets.tryAcquire('pi'), true);
  assert.equal(budgets.tryAcquire('pi'), false); // over budget, silent
  assert.equal(budgets.tryAcquire('other'), true); // per-device, not global
});

test('budgets: release frees the slot', () => {
  const budgets = new DeviceBudgets(1);
  budgets.tryAcquire('pi');
  assert.equal(budgets.tryAcquire('pi'), false);
  budgets.release('pi');
  assert.equal(budgets.tryAcquire('pi'), true);
});

test('budgets: release without acquire is a no-op (hostile input)', () => {
  const budgets = new DeviceBudgets(1);
  budgets.release('pi');
  assert.equal(budgets.tryAcquire('pi'), true);
});
```

- [ ] **Step 2: Run it** — `npm test`; FAIL.

- [ ] **Step 3: Implement** — in `src/admission.ts`:

```ts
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
```

Wire into `handleBeaconStream` (libp2p.ts): on admitted relay-mode connections, `budgets.tryAcquire(peerId)` before dialing the target — on `false`, silent abort (same refusal branch); release via `finally` when both pipes settle:

```ts
// after admission, before dialTarget:
if (config.budgets && !config.budgets.tryAcquire(requestorPeerId)) {
  stream.abort(new Error('refused'));
  return;
}
// ... existing pipes, wrapped:
const piped = Promise.allSettled([
  pipeDuplex({ readable: rest, writable: targetDuplex.writable }, targetDuplex),
  pipeDuplex(targetDuplex, streamDuplex),
]);
void piped.finally(() => config.budgets?.release(requestorPeerId));
```

`BeaconNodeConfig` gains `readonly budgets?: DeviceBudgets;`.

- [ ] **Step 4: Run it** — `npm test`; PASS.
- [ ] **Step 5: Commit** — `git add src/admission.ts src/libp2p.ts test/budgets.test.ts && git commit -m "Per-device connection budgets at admission (D-208)"`

### Task B4: Config admission + listenHost

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/config.ts`
- Modify: `12_SwISD-collection/SwISD-beacon/src/libp2p.ts` (use listenHost)
- Test: `12_SwISD-collection/SwISD-beacon/test/config-admission.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// test/config-admission.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../src/config.js';
import { verifierOf } from '../src/admission.js';

const BASE = {
  swarmId: '0x' + 'a'.repeat(64),
  trustedPeers: ['12D3KooW' + 'A'.repeat(44)],
};

test('admission verifiers accepted as {deviceId, verifier} records', () => {
  const c = validateConfig({ ...BASE, admissionVerifiers: [{ deviceId: 'pi', verifier: verifierOf('k') }] });
  assert.deepEqual(c.admissionVerifiers, [{ deviceId: 'pi', verifier: verifierOf('k') }]);
});

test('admission verifier must look like sha256 hex — garbage refused', () => {
  assert.throws(() => validateConfig({ ...BASE, admissionVerifiers: [{ deviceId: 'pi', verifier: 'nope' }] }), /sha256 hex/);
});

test('listenHost accepted; defaults preserved', () => {
  assert.equal(validateConfig({ ...BASE, listenHost: '127.0.0.1' }).listenHost, '127.0.0.1');
  assert.equal(validateConfig(BASE).listenHost, '0.0.0.0');
});
```

- [ ] **Step 2: Run it** — `npm test`; FAIL.

- [ ] **Step 3: Implement** — in `config.ts`: `BeaconConfig` gains

```ts
/** Admission verifiers ({deviceId, verifier: sha256 hex}) — at-rest form only, keys never stored (D-203). */
readonly admissionVerifiers?: ReadonlyArray<{ readonly deviceId: string; readonly verifier: string }>;
/** Listen host for the relay transport. Gateway mode MUST scope this (see systemd profile, D-206). */
readonly listenHost?: string;
```

Validation:

```ts
const VERIFIER_PATTERN = /^[0-9a-f]{64}$/;
if (c.admissionVerifiers !== undefined) {
  const ok = Array.isArray(c.admissionVerifiers) && c.admissionVerifiers.every(
    (v) => typeof v === 'object' && v !== null
      && typeof (v as Record<string, unknown>).deviceId === 'string'
      && typeof (v as Record<string, unknown>).verifier === 'string'
      && VERIFIER_PATTERN.test((v as Record<string, unknown>).verifier as string)
  );
  if (!ok) throw new Error('beacon config: admissionVerifiers must be {deviceId, verifier: sha256 hex} records');
}
if (c.listenHost !== undefined && (typeof c.listenHost !== 'string' || c.listenHost.length === 0)) {
  throw new Error('beacon config: listenHost must be a non-empty IP/hostname string');
}
```

Return-line additions: `admissionVerifiers: (c.admissionVerifiers as BeaconConfig['admissionVerifiers']) ?? undefined`, `listenHost: (c.listenHost as string) ?? '0.0.0.0'`.

In `libp2p.ts` `createBeaconNode`: `BeaconNodeConfig` gains `readonly listenHost?: string;` and the listen line becomes:

```ts
addresses: { listen: [`/ip4/${config.listenHost ?? '0.0.0.0'}/tcp/${config.listenPort}`] },
```

(The relay transport is the public service — 0.0.0.0 is correct FOR IT; the law D-206 scopes admin surfaces, which standalone has none. The runbook binds the proxy, not the beacon, for HTTP surfaces.)

- [ ] **Step 4: Run it** — `npm test`; PASS.
- [ ] **Step 5: Commit** — `git add src/config.ts src/libp2p.ts test/config-admission.test.ts && git commit -m "Config: admission verifiers + listenHost (D-203/D-206)"`

### Task B5: Signed-release boot gate

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/boot.ts`
- Test: `12_SwISD-collection/SwISD-beacon/test/boot-release.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// test/boot-release.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSignerFromPrivateKeyBytes } from '@libp2p/crypto/keys';
import { signReleaseManifest, verifyReleaseManifest } from '../src/release.js';

test('verifyReleaseManifest: correct signature + matching digest = valid', async () => {
  const signer = await generateKeyPairSignerFromPrivateKeyBytes(
    new Uint8Array(32).fill(1) as never
  ); // adapt to the minting API actually available in @libp2p/crypto/keys (see note)
  const manifest = { release: 'test-1', files: { 'boot.js': 'fake-digest' } };
  const signed = await signReleaseManifest(signer, manifest);
  assert.equal(await verifyReleaseManifest(signer.publicKey, manifest, signed), true);
});

test('verifyReleaseManifest: tampered manifest = invalid', async () => {
  const signer = await generateKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(1) as never);
  const manifest = { release: 'test-1', files: { 'boot.js': 'fake-digest' } };
  const signed = await signReleaseManifest(signer, manifest);
  const tampered = { ...manifest, release: 'test-2' };
  assert.equal(await verifyReleaseManifest(signer.publicKey, tampered, signed), false);
});
```

ADAPT the signer minting to the API actually present in `@libp2p/crypto/keys` (the beacon already depends on it transitively via libp2p; if key generation needs `generateKeyPair('Ed25519')`, use that). The verification function must use the SAME ed25519 primitives as core's `sign-release.ts` (swisd-core delivery/identity) — inspect `12_SwISD-collection/SwISD-core/src/delivery/` for the exact sign/verify calls and mirror them so the ops-skin signer and the beacon verifier agree. This mirroring is the point: one signer, two consumers.

- [ ] **Step 2: Run it** — `npm test`; FAIL.
- [ ] **Step 3: Implement** — new `src/release.ts`:

```ts
// 1. Relative path: src/release.ts
// 2. Description: Signed-release verification (D-207) — the beacon boots only on a release whose manifest
//    carries a valid ed25519 signature from the ops-skin signer (mirrors swisd-core sign-release.ts).
// 3. Expects: A manifest { release, files: Record<string, digest> } and a detached signature over its canonical JSON.
// 4. Provides: signReleaseManifest, verifyReleaseManifest — constant-shape canonicalization, ed25519.

// ADAPT imports to the exact ed25519 helpers core's sign-release.ts uses (delivery/identity) — mirror, don't reinvent.
```

Plus the boot wiring in `boot.ts`: after config load, if a `release.json` + `release.json.sig` pair sits next to the entrypoint, verify with the pinned public key from config (`releasePublicKey?: string` — base64/protobuf form; validation: base64 non-empty) — invalid/absent signature when the pin is configured = refuse boot with the silent-nonexistence exit (process exits nonzero, nothing binds). No pin configured = boot proceeds (self-hosted dev mode), warned once on stderr.

- [ ] **Step 4: Run it** — `npm test`; PASS.
- [ ] **Step 5: Commit** — `git add src/release.ts src/boot.ts src/config.ts test/boot-release.test.ts && git commit -m "Signed-release boot gate (D-207)"`

### Task B6: Hardened systemd unit (in SwISD-core)

**Files:**
- Create: `12_SwISD-collection/SwISD-core/systemd/swisd-beacon.service`

- [ ] **Step 1: Write the unit** (ops skin lives in core per D-006; no unit tests — validated at Pi deployment, D-210):

```ini
# /etc/systemd/system/swisd-beacon.service — hardened edge profile (D-206)
[Unit]
Description=SwISD beacon (untrusted relay edge)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
# Config + verifiers live here; the device keys themselves are NEVER on this host (D-204).
Environment=SWISD_BEACON_CONFIG=/etc/swisd-beacon/config.json
ExecStart=/usr/bin/node /opt/swisd-beacon/dist/src/boot.js
Restart=on-failure
RestartSec=5

# Sandbox: the relay needs network + nothing else.
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
CapabilityBoundingSet=
AmbientCapabilities=
MemoryDenyWriteExecute=yes
RestrictSUIDSGID=yes
SystemCallArchitectures=native
# Identity key injected read-only via credential fd — never a world-readable file (D-204).
LoadCredential=beacon.key:/etc/swisd-beacon/creds/beacon.key
ReadOnlyPaths=/etc/swisd-beacon

[Install]
WantedBy=multi-user.target
```

- [ ] **Step 2: Sanity** — `systemd-analyze verify` is unavailable cross-host; note in the runbook that the Pi boot test (D-210) validates it.
- [ ] **Step 3: Commit (in SwISD-core)** — `git add systemd/swisd-beacon.service && git commit -m "Hardened beacon edge unit: zero caps, strict sandbox, credential fd (D-206)"`

### Task B7: Deploy runbook (books — Murtle lane)

**Files:**
- Create: `12_SwISD-collection/SwISD-beacon/mcp/runbook.md`

- [ ] Contents (checkbox structure, dry):
  1. **Key minting (GPU box, offline)** — `mintDeviceKey` per device (pi, dev-machine); record verifiers; distribute keys out-of-band.
  2. **Beacon host setup** — config.json shape (`swarmId`, `mode: relay`, `trustedPeers`, `admissionVerifiers`, `listenPort`, `listenHost`), verifier file placement, credential fd path.
  3. **E2E mTLS (D-202)** — cert authority on the GPU box; server cert for the Pi-side endpoint, client cert for the dev machine; openssl one-liners; the OpenAI SDK base URL points at the mTLS endpoint via the relay.
  4. **Firewall/proxy** — single relay port; nftables rate-limit snippet; reverse-proxy TCP stream block with per-IP connection limits.
  5. **Signed release deploy** — sign with the ops-skin key, ship `release.json` + sig, pinned public key in config.
  6. **Rotation (D-209)** — revoke verifier at beacon, mint new key on GPU box, redistribute.
  7. **What each hop can see** — the visibility table from the spec, restated for the operator.
- [ ] Commit: `git add mcp/runbook.md && git commit -m "Deploy runbook: keys, mTLS, firewall, rotation (D-201/D-202/D-205/D-208/D-209)"`

### Task B8: Verification + deferred ledger

- [ ] `npm test` in 15 (all suites) + `npx tsc --noEmit` — full green.
- [ ] Build (`npm run build` if configured) — clean.
- [ ] 13 BACKLOG: the deferred items (Pi boot test, real-tailnet integration) confirmed present as `[ ]` (D-210) — they are, from the books pass; no action if so.

---

## Self-review (performed at write time)

- **Spec coverage:** §Components admission keys → B1/B2; budgets → B3; config/listen → B4; supply chain → B5; systemd → B6; runbook (mTLS, firewall, rotation, visibility) → B7; deferred → B8. D-201…D-210 all mapped; D-210 stays deferred by design.
- **Known risk, flagged:** B5's signer-mirroring depends on core's delivery/identity API shape — the implementer must inspect `12_SwISD-collection/SwISD-core/src/delivery/` and mirror the exact primitives; if core's API is private/unexported, surface that in the report rather than duplicating crypto code.
- **Type consistency:** `DeviceVerifier {deviceId, verifier}` (B1) = config `admissionVerifiers` records (B4) = runbook persistence (B7). `checkAdmission` verdict reuses `GateVerdict` — no new verdict type. Handshake `auth` (B2) consumed only when `auth.keyId === connectionPeerId` — keyId is the deviceId, deviceId is the verified connection peer id.

---

## Amendment 1 (2026-11-28, audit triage)

Owner triage of a security audit. B2 review verdict: PASS (commit-scope lesson recorded). B1/B2 code STANDS with per-beacon key scope (D-211): each beacon's registry holds only its own verifiers; devices hold one key per beacon; no PAKE; bearer key over noise-encrypted transport (7ed0e60) is the shipped scope. New laws: D-211…D-216 in GOSPEL.md. Findings #8/#10/#12 recorded as BACKLOG Low/Info.

### Task B2a: Target validation (High, audit #3)

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/gate.ts` (or admission.ts), `12_SwISD-collection/SwISD-beacon/src/libp2p.ts`
- Test: `12_SwISD-collection/SwISD-beacon/test/target-validation.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// test/target-validation.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAdmission } from '../src/admission.js';
import { type BeaconGate } from '../src/gate.js';

const gate: BeaconGate = {
  swarmId: '0x' + 'a'.repeat(64),
  isTrustedPeer: (id) => id === 'trusted-target',
  dialTarget: async () => { throw new Error('not used here'); },
};
```

- [ ] **Step 2: Implement** — extend `checkAdmission` to take `target: string`; after the requestor checks, verify `gate.isTrustedPeer(target)` — refusal reason `'untrusted-target'`, silent abort. `handleBeaconStream` passes `handshake.target` into the check BEFORE `dialTarget` is called.

- [ ] **Step 3: Run it** — `npm test`; PASS (admitted requestor + untrusted target = refused; trusted target = passes).
- [ ] **Step 4: Commit** — `git add src/gate.ts src/libp2p.ts test/target-validation.test.ts && git commit -m "Target validation: beacon dials only trusted swarm peers (D-212, audit #3)"`

### Task B2b: Resource limits (High, audit #2)

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/libp2p.ts` (createLibp2p config + readHandshake), `12_SwISD-collection/SwISD-beacon/src/relay.ts` (pipe timeout option)
- Test: `12_SwISD-collection/SwISD-beacon/test/resource-limits.test.ts`

- [ ] **Step 1: Implement**
  1. Handshake read deadline — wrap `readHandshake` in AbortController with configurable `handshakeTimeoutMs` (default 10_000); race `reader.read()` against the deadline; timeout = `stream.abort` (silent).
  2. `createLibp2p` gains `connectionManager: { minConnections: 0, maxIncomingConnections: 64, maxIncomingPerPeer: 4 }` — check `@libp2p/interface` config field names against the installed version (inspect node_modules, adapt).
  3. yamux: `yamux({ maxStreams: 32 })` if the installed API supports it (verify).
  4. `dialTarget` race: config `dialTimeoutMs` default 10_000 — `Promise.race` against the dial; timeout = refusal + abort.
- [ ] **Step 2: Test** — fake stream that drips bytes slowly → handshake times out and aborts; budget of concurrent handler invocations not exceeded (if testable at unit level).
- [ ] **Step 3: Run it** — `npm test`; PASS.
- [ ] **Step 4: Commit** — `git add src/libp2p.ts src/relay.ts test/resource-limits.test.ts && git commit -m "Resource limits: handshake deadline, connection caps, dial timeout (D-213, audit #2)"`

### Task B2c: Backpressure + log hygiene (Medium, audit #4/#5)

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/libp2p.ts` (messageStreamToDuplex pull-based; rest-pump bounded; handler catch logging), `12_SwISD-collection/SwISD-beacon/src/relay.ts` (abort not close)
- Test: `12_SwISD-collection/SwISD-beacon/test/backpressure.test.ts`

- [ ] **Step 1: Implement**
  1. `messageStreamToDuplex` readable becomes pull-based: use `pull(controller)` calling stream-related read on demand rather than `start()`-pump-everything (verify MessageStream semantics — if the transport pushes, implement a bounded queue of N=64 chunks with awaited drain).
  2. rest-pump: bounded via the same pattern, or keep recursion but only after downstream read (state clearly what's possible with the API).
  3. Handler catch: `console.error('[beacon] handler failed:', err instanceof Error ? err.name : 'error', hashOf(err.message))` — fixed prefix + sha256 hex of message (or just err.name + length), never raw message on the edge (D-214).
  4. relay.ts `relayConnection` rejection: `writable.abort(...)` instead of close (D-205 alignment). Keep close() only if the Duplex contract lacks abort — check; if it lacks abort, add abort to the Duplex interface as optional and use when present.
- [ ] **Step 2: Run it** — `npm test`; PASS.
- [ ] **Step 3: Commit** — `git add src/libp2p.ts src/relay.ts test/backpressure.test.ts && git commit -m "Backpressure bounds + log hygiene + abort-not-close (D-214/D-216, audit #4/#5/#7)"`

### Task B2d: Fail-closed edge config (Medium, audit #6)

**Files:**
- Modify: `12_SwISD-collection/SwISD-beacon/src/config.ts`
- Test: `12_SwISD-collection/SwISD-beacon/test/config-edge.test.ts`

- [ ] **Step 1: Implement** — `BeaconConfig` gains `edge?: boolean` (default false). `validateConfig`: when `edge === true` and `admissionVerifiers` absent/empty → hard error `'edge beacons require armed admission (D-215)'`; `edge === true` requires `mode === 'relay'` (gateway forbidden on edge — D-201). boot.ts is WIP sibling — coordinate: if uncommitted, only touch config.ts and note boot wiring as owed.
- [ ] **Step 2: Run it** — `npm test`; PASS.
- [ ] **Step 3: Commit** — `git add src/config.ts test/config-edge.test.ts && git commit -m "Fail-closed edge config: admission mandatory, relay-only (D-215)"`

### Task B2e: Unit hardening completion (Low, audit #9 — in SwISD-core)

**Files:**
- Modify: `12_SwISD-collection/SwISD-core/systemd/swisd-beacon.service`

- [ ] **Step 1: Implement** — add `MemoryMax=512M`, `PrivateDevices=yes` (verify present), `ProtectClock=yes`, `ProtectHostname=yes`; add a comment that the beacon unit assumes the D-206 profile. Setup-written config gets mode 0600.
- [ ] **Step 2: Commit (in SwISD-core)** — `git add systemd/swisd-beacon.service && git commit -m "Beacon unit: memory ceiling + sandbox completion (D-206/D-213)"`

**Note:** B3/B4 config tasks must set `edge: true` in the reference config example.
