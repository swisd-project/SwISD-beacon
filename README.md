# swisd-beacon

Trusted-swarm-gated relay between SwISD swarm peers and end devices. Relay mode by default; gateway mode behind a flag (deferred stub — see Modes). Version 0.1.0, MPL-2.0, © 2026 Homahuki GmbH.

## Hard law

- No trusted swarm = the beacon does not exist. Boot needs a swarm ID + a trusted-peer predicate + a target dialer (`assertGateReady`); without all three it binds no port, advertises nothing, answers nothing.
- Refusals are silent nonexistence: the stream is aborted (RST-style), never cleanly closed. A clean close would reveal a beacon exists (D-b3).

## What it is / is not

- Is: a relay / loading-dock library + CLI (`bin/swisd-beacon.ts`). Depends on `swisd-core`, `swisd-network` (dependency direction, core D-003).
- Is not: a UI. Not a P2P layer of its own — delegates transport to libp2p + `swisd-network`.

## Modes

| Mode | Default | Behaviour |
| --- | --- | --- |
| Relay | yes | Ciphertext-only passthrough. Never terminates encryption. Pipes bytes with zero inspection (`pipeDuplex`). |
| Gateway | no | Flag-gated. Terminates + re-encrypts, per-device ACLs, usage accounting. **OFF until S4 — deferred stub; do not enable.** |
| Gate | — | Trusted-swarm gate: boot gating + per-connection admission (unknown swarm / untrusted peer / untrusted target → refused). |

Gateway is a KNOWN STUB (S4): `admit()` checks swarm-ID + ACL and creates a `UsageRecord`, but `account()` / `close()` are never called from the live pipe — every record stays at 0 bytes, `endedAt` never set. Re-encryption and byte accounting are not wired. Gateway mode is OFF in all deployments.

## Protocol

- Inbound: `/swisd/beacon/1.0.0` (`BEACON_PROTOCOL`). Target dial: `/swisd/beacon/relay/1.0.0` (`BEACON_RELAY_PROTOCOL`).
- Handshake: one newline-delimited JSON line, then the payload stream flows untouched.
- Fields: `swarmId` (must match the gate), `peerId` (self-declared, unverified — never used for admission), `target`, optional `auth` `{keyId, key}` (device-key layer, D-203).
- Admission identity = the noise-verified connection peer, not `peerId` (D-b1).
- Caps: handshake line ≤ 4 KB (`HANDSHAKE_MAX_BYTES`); handshake read + target dial deadline 10 s (D-213).

## Install / build / test

- Node ≥ 22, strict ESM.
- Deps: `swisd-core` (`file:../SwISD-core`), `swisd-network` (`file:../SwISD-network`); libp2p 3.3.9 stack (tcp 11.0.29, mdns 12.0.30, noise 17.0.0, yamux 8.0.1).

```sh
npm install
npm run build    # tsc → dist/
npm test         # node --import tsx --test test/*.test.ts
npm run clean
```

## Modules

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | Barrel; public surface. |
| `src/gate.ts` | Trusted-swarm gate: `assertGateReady` boot gating, `checkConnection` per-connection admission. |
| `src/relay.ts` | Dumb relay: ciphertext-only piping, transport-agnostic `Duplex`. |
| `src/gateway.ts` | Gateway mode (OFF, S4 stub): ACL enforcement, usage records. |
| `src/admission.ts` | Device-key admission (D-203): verifier-only storage, constant-time, target validation (D-212), per-device budgets. |
| `src/client.ts` | End-device client contract: connect to a target via the beacon. |
| `src/libp2p.ts` | libp2p v3 binding: TCP + mDNS + noise/yamux, protocol + newline-JSON handshake, admission, piping. |
| `src/config.ts` | Config load / validate (`swarmId`, `mode`, `listenPort`, `trustedPeers`, `lan`). |
| `src/boot.ts` | `startBeacon(config)`. |

## Config

`BeaconConfig` — validated with hard errors, never silent fixes:

| Field | Type | Default | Note |
| --- | --- | --- | --- |
| `swarmId` | string | `''` | 0x + 64 hex (core D-001). Empty = boot refused. |
| `mode` | `'relay'` \| `'gateway'` | `'relay'` | gateway = flag, OFF until S4. |
| `listenPort` | number | 4411 | 1–65535. |
| `trustedPeers` | string[] | `[]` | base58 peer IDs (Qm… / 12D3KooW…); empty = dead weight. |
| `lan` | boolean | `false` | mDNS advertise; OFF = silent to strangers. |

## Run (CLI)

Config path: `--config <path>` | `$BEACON_CONFIG` | `./beacon.config.json`.

```sh
npm run setup   # writes a config template + prints a hardened systemd unit
npm start       # loads config and boots (relay default; gateway via config)
```

Hardening (scoped exception to core D-006, owner-resolved 2026-11-27): `setup` prints a hardened systemd unit — `ProtectSystem=strict`, `NoNewPrivileges`, `PrivateTmp`, empty `CapabilityBoundingSet`, `RestrictAddressFamilies=AF_INET/6/UNIX`. Keep the listen port above 1024.

## Security

- Silent nonexistence: refusals abort, never clean close, no error channel, no existence hint (D-b3).
- Log hygiene: fixed string + error name + 12-hex sha256 digest of the message; never raw peer-controlled content (D-214).
- Budgets: per-device concurrent-connection cap (`DeviceBudgets`, D-208); over budget = silent refusal.
- Admission keys (D-203 / D-211): verifier hashes only at rest, constant-time compare, per-beacon scope.
- Target validation (D-212): dials only gate-trusted targets, BOTH modes (one check in `src/libp2p.ts` before the budget slot is taken); refusal `untrusted-target`, silent abort.
- Connection caps: `maxConnections 64`, `inboundConnectionThreshold 5`, `maxIncomingPendingConnections 10`; yamux 64 / 64 streams.

## Tests

- `node:test` + tsx, zero test deps (core D-004). 64 tests / 7 suites, 0 fail.
- `test/`: `admission`, `backpressure`, `beacon`, `boot`, `budgets`, `handshake-admission`, `libp2p`, `relay`, `resource-limits`, `target-validation` (`.test.ts`).

## Governance

- Domain binder + set: `mcp/` (AGENTS.md, GOSPEL.md, GUIDE.md, FILETREE.md, BACKLOG.md).
- Shared SwISD law (keys, ledger, dependency direction, test harness, README style, ops skin): `../SwISD-core/mcp/GOSPEL.md` (D-001…D-006). Pointer, not copy.
- Beacon domain decisions D-201…D-216 + drafts D-b1…D-b5: `mcp/GOSPEL.md`; detail in `mcp/specs/`.
