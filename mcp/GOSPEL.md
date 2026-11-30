<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/GOSPEL.md
- Description: Locked decisions and environment law for swisd-beacon.
- Input: Owner decisions, the codebase, and the shared SwISD laws in ../SwISD-core/mcp/GOSPEL.md.
- Output: Domain-specific law; pointers to the canonical shared laws.
- Provides: The law for this domain. Shared SwISD laws are pointed at, never copied.
-->

# SwISD-Beacon gospel

Shared SwISD laws live canonically in `../SwISD-core/mcp/GOSPEL.md` (D-001…D-006). Pointers only:

- Ledger swarm ID format 0x + 64 hex — core gospel D-001.
- Dependency direction: beacon → network → core, never the reverse — core gospel D-003.
- Tests: node:test + tsx only, zero new test dependencies — core gospel D-004.
- READMEs dry — core gospel D-005.
- Ops skin in core (systemd units) — core gospel D-006. SCOPED EXCEPTION (owner-resolved 2026-11-27): the beacon keeps its own hardened systemd unit — `setup` prints it — beacon-specific containment, scoped to this domain.

## Locked decisions

- HARD LAW: beacon requires a trusted swarm. No swarm ID + trusted-peer predicate = beacon does not exist; refuse to boot (enforced: `assertGateReady`, `validateConfig`). For anything but the trusted swarm the beacon is silent nonexistence.
- Design decision C: mode-switched. Dumb relay by default; smart gateway behind a flag.
- Dumb relay mode never terminates encryption — end-to-end Noise passes through, beacon sees ciphertext only.
- Gateway mode (flag): terminates and re-encrypts; per-device ACLs; usage accounting. STATUS: OFF until S4 lands (known stub — see Gateway class doc, src/gateway.ts). Do not enable.
- LAN mode advertises over mDNS; discovery filtered by swarm ID. DEFAULT OFF — behind the `lan` config flag (see D-b4 draft).

## Domain decisions (D-201… — beacon's own scheme)

Scheme note: core owns D-001…D-006; SwISD-network numbers its own D-101…; this domain numbers its own D-201… to keep namespaces apart. Detail home is `specs/beacon-hardening-design-2026-11-28.md` — pointers only, no copies.

- D-201: Public-edge beacon is UNTRUSTED — relay mode only, ciphertext-only; it never terminates content TLS. Gateway mode forbidden on the public edge host. Spec §2.
- D-202: Content is end-to-end TLS with mTLS (dev machine ↔ Pi-side endpoint); beacon compromise yields ciphertext only. Spec §2, §5.
- D-203: Admission keys are a separate door from content: per-device keys, proof-of-key (HMAC challenge / PSK envelope) at handshake; beacon holds verifier hashes only. Spec §4.1.
- D-204: Keys minted on the offline GPU box, distributed out-of-band; per-device keys = individual revocation. Spec §4.1.
- D-205: Rejected keys, unknown swarms, untrusted peers → silent nonexistence (abort/drop), never a clean close or error page. Extends the D-b3 hard law to the admission layer. Spec §3, §4.1.
- D-206: Beacon systemd hardening profile: DynamicUser, NoNewPrivileges, ProtectSystem=strict, ProtectHome, PrivateTmp, empty CapabilityBoundingSet, RestrictAddressFamilies=AF_INET/6/UNIX, LoadCredential for identity key; admin/API binds 127.0.0.1 or tailnet only, never 0.0.0.0. Scoped exception to core D-006 (owner-resolved). Spec §4.3.
- D-207: Signed releases only (core sign-release.ts + OTA pipeline); verification on boot; unsigned = refuse to boot. Spec §4.4.
- D-208: Rate limiting at the reverse proxy / nftables layer in front of the relay, not in the beacon process; per-device budgets use the Gateway UsageRecord accounting pattern at admission. Spec §4.2.
- D-209: Key rotation = out-of-band mint → verifier add → revoke old; overlap allowed; no content re-keying. Spec §6.
- D-210: Real-tailnet/domain integration test and Pi boot test of the systemd profile deferred to deployment; unit tests are the shipped gate. Spec §7.
- D-211 (audit triage 2026-11-28): PER-BEACON KEY SCOPE — each beacon's registry holds only its own verifiers; devices hold one key per beacon. No PAKE. Compromise of a beacon burns only that beacon's keys; revocable. Bearer key over noise-encrypted transport (commit 7ed0e60) STANDS with this scope note — no crypto rewrite. Hardening plan Amendment 1.
- D-212 (audit triage 2026-11-28; mode-agnostic re-test 2026-11-30): TARGET VALIDATION — the beacon dials only gate-trusted targets. Enforced MODE-AGNOSTICALLY: a single `gate.isTrustedPeer(target)` check in `src/libp2p.ts` `handleBeaconStream`, AFTER the `!admitted` abort and BEFORE the per-device budget slot is taken (a refused target leaks no slot), applies to both relay and gateway mode. Relay mode also checks it inside `checkAdmission`; gateway `admit()` (src/gateway.ts) checks swarm-ID + device-ACL only, so the shared check is what closes the gateway-mode hole. The beacon keeps dialing targets (owner ruling); refusal reason 'untrusted-target', silent abort. Hardening plan Amendment 1, Task B2a.
- D-213 (audit triage 2026-11-28): RESOURCE LIMITS — handshake read deadline (AbortController), connectionManager caps (maxIncomingConnections/maxIncomingPerPeer), yamux maxStreams cap, dial timeout on `dialTarget`, idle reaper/pipe timeout. The edge process must survive slow-loris without systemd. Hardening plan Amendment 1, Task B2b.
- D-214 (audit triage 2026-11-28): LOG HYGIENE on the edge — fixed strings + hash/length of offending input only; never log raw peer-controlled content. Hardening plan Amendment 1, Task B2c.
- D-215 (audit triage 2026-11-28): FAIL-CLOSED EDGE — `edge: true` config requires armed admission verifiers (absent/empty = config validation refuses boot); gateway mode forbidden on edge (D-201). No silent gate-only on the public edge. Hardening plan Amendment 1, Task B2d.
- D-216 (audit triage 2026-11-28): BUFFER BOUNDS — transport adapters must be pull-based or bounded (messageStreamToDuplex, rest-pump); the backpressure claim must be true. Hardening plan Amendment 1, Task B2c.

## Draft decisions — pending owner approval (D numbers not yet assigned)

- [DRAFT D-b1] Admission identity = noise-verified connection peer ONLY. Handshake `peerId` is self-declared, never consulted (enforced: src/libp2p.ts `handleBeaconStream`).
- [DRAFT D-b2] Handshake line hard-capped at 4 KB; beyond = stream abort (memory-DoS defense; enforced: `HANDSHAKE_MAX_BYTES`).
- [DRAFT D-b3] Refused peers get `stream.abort()` — true silent nonexistence, never a clean close (a clean close reveals a beacon exists). Enforced in src/libp2p.ts; the transport-agnostic `relay.ts` refusal path still closes — law is scoped to the libp2p surface.
- [DRAFT D-b4] mDNS LAN advertise behind `lan` config flag, DEFAULT OFF.
- [DRAFT D-b5] Standalone trust source = config allowlist (`trustedPeers`, base58 shape-validated: Qm…/12D3KooW…). The gate takes a predicate; a live TrustRegistry (12_SwISD-collection/SwISD-network/src/peer/trust.ts) can replace it. Upgrade path noted, not implemented.
