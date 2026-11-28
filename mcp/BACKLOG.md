<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/BACKLOG.md
- Description: Work ledger for swisd-beacon — phases, tasks, state.
- Input: Owner tasks and completed work.
- Output: Open and done items with state markers.
- Provides: Task state. Never holds locked decisions (GOSPEL.md owns those).
-->

# SwISD-Beacon backlog
State markers (standard §3): `[ ]` open · `[~]` under development · `[x]` done and tested.

## Beacon mode C (relay + gateway)
- [ ] Scaffold beacon library: package.json, tsconfig, src/ + test/ skeleton (node:test + tsx)
- [ ] Relay mode: boot libp2p node with relay transport, advertise over mDNS (LAN), circuit-relay for p2p stream
- [ ] Trusted-swarm gate: beacon boots only with a swarm ID + TrustRegistry; unknown swarm = silent nonexistence
- [ ] Gateway mode (flag): terminate + re-encrypt, per-device ACLs, usage accounting
- [ ] Tests: relay round-trip, untrusted-swarm refusal, gateway ACL enforcement, ciphertext-only relay guarantee

## End-device transport shim (beacon duplex → local HTTP)
- [ ] Client-side shim: pipe beacon duplex stream → local HTTP upstream `127.0.0.1:8000` (OpenAI-compatible llama-server / vLLM), so an end device serves a model endpoint through the beacon — the beacon relays ciphertext only and has no HTTP listener
- [ ] Contract the shim implements: `connect()` from `src/client.ts` — simple connect for user servers
- [ ] Constraint: shim's device carries ledger-derived swarm credentials (swarmId `/^0x[0-9a-f]{64}$/`) and is present in TrustRegistry, or gate.ts drops it silently
