<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/FILETREE.md
- Description: File tree of swisd-beacon — the single owner of all paths and module boundaries.
- Input: The actual repository shape.
- Output: The tree as it is.
- Provides: Paths, module boundaries, naming. Concepts and decisions live in GUIDE/GOSPEL.
-->

# SwISD-Beacon file tree

Actual tree (flat `src/`, verified 2026-11-27).

```
12_SwISD-collection/SwISD-beacon/
├── src/
│   ├── index.ts                 # barrel export (public surface)
│   ├── config.ts                # BeaconConfig: load/validate/default (swarmId, mode, listenPort, trustedPeers, lan)
│   ├── boot.ts                  # startBeacon(): gate from config → node; relay + gateway modes
│   ├── gate.ts                  # trusted-swarm gate: boot gating + per-connection admission
│   ├── relay.ts                 # dumb relay: ciphertext-only piping, transport-agnostic Duplex
│   ├── gateway.ts               # flag mode: ACL + usage accounting (S4 stub — see class doc)
│   ├── client.ts                # end-device connect contract
│   └── libp2p.ts                # libp2p binding: TCP + mDNS(lan flag) + noise/yamux, handshake, piping
├── bin/
│   └── swisd-beacon.ts          # CLI: setup (config template + systemd unit) / start
├── test/                        # node:test + tsx
│   ├── beacon.test.ts           # gate admission / refusal
│   ├── relay.test.ts            # relay round-trip, ciphertext-only
│   ├── libp2p.test.ts           # handshake, cap, abort-on-refuse
│   └── boot.test.ts             # startBeacon from config
├── dist/                        # tsc output (gitignored)
├── package.json                 # bin + setup/start/audit scripts; swisd-core/network file: deps
├── tsconfig.json
├── README.md
└── mcp/                         # this folder (docs, uncommitted)
    └── specs/                   # design specs (owner-locked); detail home for gospel decisions
        └── beacon-hardening-design-2026-11-28.md  # hardening spec: trust model, layers, D-201…D-210 detail
```
