<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/GUIDE.md
- Description: Architecture of swisd-beacon — stack, concepts, module conventions.
- Input: The codebase, GOSPEL.md, and the shared laws in ../SwISD-core/mcp/GOSPEL.md.
- Output: Concepts, module layout, build/test/run recipes.
- Provides: The canonical architecture reference for swisd-beacon.
-->

# SwISD-Beacon guide

- Node 22+, strict ESM, TypeScript. libp2p v3 (TCP + noise + yamux, MessageStream API).
- Install: `npm install` (pulls swisd-core + swisd-network via `file:../12`, `file:../13`). Build: `npm run build` (tsc → dist/). Test: `npm test` (`node --import tsx --test test/*.test.ts`).

## Run

```sh
npm run setup                    # writes ./beacon.config.json template + prints hardened systemd unit
npm start                        # boots from ./beacon.config.json
# config path: --config <path> | BEACON_CONFIG | ./beacon.config.json
```

## Config (src/config.ts)

| Field | Law |
| --- | --- |
| `swarmId` | `0x` + 64 hex digits (core gospel D-001). Missing/malformed = boot refused. |
| `mode` | `relay` (default) \| `gateway` (OFF until S4 — see Gateway class doc). |
| `listenPort` | int 1–65535, default 4411. |
| `trustedPeers` | non-empty base58 peer IDs (`Qm…`/`12D3KooW…`). Standalone trust source; the gate takes a predicate — TrustRegistry can replace it (BACKLOG). |
| `lan` | mDNS advertise, default OFF. |

Validation is strict: first violation throws, never a silent default boot.

## Layout (flat — paths owned by FILETREE.md)

- `src/config.ts` — BeaconConfig, load/validate/default.
- `src/boot.ts` — `startBeacon(config)`: gate from config, boot node, wire dialer.
- `src/gate.ts` — BeaconGate, `assertGateReady`, `checkConnection`.
- `src/relay.ts` — ciphertext-only piping, transport-agnostic `Duplex`.
- `src/gateway.ts` — ACL + usage accounting (S4 stub; class doc owns rationale).
- `src/client.ts` — end-device connect contract.
- `src/libp2p.ts` — node creation, handshake, admission, abort-on-refuse.
- `bin/swisd-beacon.ts` — CLI: `setup` / `start`.
- `src/index.ts` — barrel; public surface. New exports go through it + package.json `exports`.

## Conventions

- Dependency direction: beacon → network → core (canonical: SwISD-core GOSPEL D-003).
- New code needs a test in `test/` (harness law: SwISD-core GOSPEL D-004).
- Hard law: no trusted swarm = no boot. See mcp/GOSPEL.md.
- Security law drafts D-b1…D-b5 live in mcp/GOSPEL.md.
