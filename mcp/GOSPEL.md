<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/GOSPEL.md
- Description: Locked decisions and environment law for swisd-beacon.
- Input: Owner decisions, the codebase, and the shared SwISD laws in ../12_swisd-core/mcp/GOSPEL.md.
- Output: Domain-specific law; pointers to the canonical shared laws.
- Provides: The law for this domain. Shared SwISD laws are pointed at, never copied.
-->

# SwISD-Beacon gospel

Shared SwISD laws live canonically in `../12_swisd-core/mcp/GOSPEL.md` (D-001…D-005). Pointers only:

- Dependency direction: beacon → network → core, never the reverse — core gospel D-003.
- Tests: node:test + tsx only, zero new test dependencies — core gospel D-004.
- READMEs dry — core gospel D-005.
- Module/protocol hash verification — the SwISD-wide law (core gospel D-001/D-002 domain).

Domain decisions

- HARD LAW: beacon requires a trusted swarm. No swarm ID + TrustRegistry = beacon does not exist; refuse to boot. For anything but the trusted swarm the beacon is silent nonexistence.
- Design decision C: mode-switched. Dumb relay by default; smart gateway behind a flag.
- Dumb relay mode never terminates encryption — end-to-end Noise passes through, beacon sees ciphertext only.
- Gateway mode (flag): validates trust against swarm IDs + TrustRegistry before relaying; terminates and re-encrypts; per-device ACLs; usage accounting.
- LAN mode advertises over mDNS like the Pis already do; discovery filtered by swarm ID.
