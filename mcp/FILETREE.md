<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/FILETREE.md
- Description: Target tree of swisd-beacon — the single owner of all paths and module boundaries.
- Input: The actual repository shape (planned — repo is scaffold only).
- Output: The tree as it should look.
- Provides: Paths, module boundaries, naming. Concepts and decisions live in GUIDE/GOSPEL.
-->

# SwISD-Beacon file tree

Planned tree — repo is empty except mcp/.

```
15_swisd-beacon/                # (planned)
├── src/
│   ├── index.ts                 # barrel export
│   ├── relay/                   # dumb relay: libp2p relay transport, circuit-relay, ciphertext-only
│   ├── gateway/                 # flag mode: terminate + re-encrypt, per-device ACLs, usage accounting
│   ├── mdns/                    # LAN advertise over mDNS (like the Pis)
│   ├── trust/                   # trusted-swarm gate: swarm ID + TrustRegistry check
│   └── client/                  # end-device connect contract for user servers
├── test/                        # node:test + tsx
│   ├── relay.test.ts / trust-gate.test.ts / gateway-acl.test.ts / ciphertext.test.ts
├── dist/                        # tsc output (gitignored)
├── package.json                 # libp2p stack + swisd-network (file:../13_swisd-network)
├── tsconfig.json
├── README.md
└── mcp/                         # this folder (docs, uncommitted)
```
