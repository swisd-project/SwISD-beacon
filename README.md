# swisd-beacon

Trusted-swarm-gated relay between SwISD swarm peers and end devices. Relay mode by default; gateway mode behind a flag.

## Modes

- **Relay (default):** ciphertext-only passthrough. Never terminates encryption.
- **Gateway (flag):** terminates, validates trust, re-encrypts. Per-device ACLs, usage accounting.
- **Gate:** no swarm ID + trusted-peer predicate → no boot, no port, no answer. No trusted swarm, no beacon.

## Install / build / test

Requires Node >= 22. Depends on `swisd-core` and `swisd-network` (file: ../12, ../13).

```sh
npm install
npm run build    # tsc → dist/
npm test         # node --import tsx --test test/*.test.ts
npm run clean
```

## Modules

- `src/index.ts` — barrel; public surface.
- `src/gate.ts` — trusted-swarm gate: boot gating, per-connection admission.
- `src/relay.ts` — dumb relay: ciphertext-only piping, transport-agnostic `Duplex`.
- `src/gateway.ts` — gateway mode: ACL enforcement, usage records.
- `src/client.ts` — end-device client contract: connect via beacon to a target.
- `src/libp2p.ts` — libp2p binding: TCP + mDNS + noise/yamux, protocol `/swisd/beacon/1.0.0`, newline-JSON handshake.
- `src/config.ts` — config load/validate (`swarmId`, `mode`, `listenPort`, `trustedPeers`, `lan`).
- `src/boot.ts` — `startBeacon(config)`.

## Run

```sh
npm run setup   # writes ./beacon.config.json + prints hardened systemd unit
npm start       # boots the beacon (config: --config <path> | BEACON_CONFIG | ./beacon.config.json)
```

Gateway mode is OFF until S4 lands (see src/gateway.ts class doc).

Tests: `test/beacon.test.ts`, `test/relay.test.ts`, `test/libp2p.test.ts`, `test/boot.test.ts` (node:test + tsx, per core gospel D-004).

## Governance

- Domain binder and document set: `mcp/` (AGENTS.md, GOSPEL.md, GUIDE.md, FILETREE.md, BACKLOG.md).
- Shared SwISD law (keys, ledger, dependency direction, test harness, README style): `../12_swisd-core/mcp/GOSPEL.md`. Pointer, not copy.
