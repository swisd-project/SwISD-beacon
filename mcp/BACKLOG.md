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
- [x] Scaffold beacon library: package.json, tsconfig, src/ + test/ skeleton (node:test + tsx)
- [x] Relay mode: libp2p node (TCP + noise/yamux), ciphertext-only piping, newline-JSON handshake
- [x] Trusted-swarm gate: boots only with swarm ID (0x + 64 hex) + trusted-peer predicate; unknown swarm = silent nonexistence
- [x] Runnable surface: src/config.ts (BeaconConfig), src/boot.ts (startBeacon), bin/swisd-beacon.ts CLI (setup: config template + hardened systemd unit; start: boot). package.json bin + setup/start/audit scripts
- [x] End-device client contract: connect() in swisd-beacon
- [x] Tests: relay round-trip, untrusted-swarm refusal, gate admission, handshake cap, boot from config (test/{beacon,relay,libp2p,boot}.test.ts)
- [x] Security law in code: noise-verified admission identity only; 4 KB handshake cap → abort; refused peers → stream.abort (silent nonexistence); mDNS LAN behind `lan` flag, default off

## Open
- [ ] S4 gateway accounting: account()/close() never called from live pipe — records stay 0 bytes, endedAt never set. Known stub; rationale + wake-up conditions in Gateway class doc (src/gateway.ts). Gateway mode must stay OFF until landed.
- [ ] TrustRegistry upgrade path: replace config allowlist predicate with live TrustRegistry (12_SwISD-collection/SwISD-network/src/peer/trust.ts). Noted, not implemented.
- [x] D-006 boundary: RESOLVED by owner — scoped exception. Core gospel D-006 says ops skin (systemd units) lives in core; the beacon keeps its own hardened systemd unit (`setup` prints it), an exception scoped to this domain. Canonical law: ../SwISD-core/mcp/GOSPEL.md D-006.
- [x] Re-test D-b1…D-b5 draft decisions (2026-11-30): all five re-verified HOLDING in code — D-b1 identity binding, D-b2 handshake 4 KB cap + timeout, D-b3 abort-on-refusal on the live libp2p path, D-b4 mDNS default off, D-b5 config-allowlist trust. ONE live hole found and closed: D-212 target-trust was relay-only (checkAdmission); gateway `admit()` checked swarm-ID + ACL only, then dialed the attacker-chosen target. Fixed mode-agnostic — single `isTrustedPeer(target)` check in `src/libp2p.ts` after the `!admitted` abort, before the budget slot (see D-212 in GOSPEL.md). D-b1…D-b5 remain DRAFTs in mcp/GOSPEL.md, approval deferred.

- [x] SUPPLY-CHAIN (RESOLVED 2026-11-30, owner pinned): the three caret deps are now exact-pinned in BOTH `package.json` and the `package-lock.json` root entry — `@libp2p/interface` 3.4.0, `@libp2p/peer-id` 6.0.18, `@multiformats/multiaddr` 13.0.3. Zero caret/tilde ranges in `package.json` and the lockfile root. The other deps (libp2p 3.3.9, @chainsafe/libp2p-noise 17.0.0, @chainsafe/libp2p-yamux 8.0.1, @libp2p/mdns 12.0.30, @libp2p/tcp 11.0.29) and both `file:` deps (SwISD-core, SwISD-network) are exact / on-disk. `npm audit --offline` = 0 vulnerabilities against the resolved tree. NOTE: transitive deps and the `../SwISD-network` sibling entry still carry their own carets — those are NOT the beacon's, not claimed resolved.

- [x] LATENT TRAP (FIXED 2026-11-30): `src/relay.ts` `relayConnection` refused path (`if (!verdict.admitted)`) now aborts-first — `if (requestorConnection.abort) requestorConnection.abort(new Error('refused')); else void requestorConnection.writable.close();` — matching D-b3 (abort-on-refusal) and the D-212 `untrusted-target` block below it. A live transport with `abort` now gets a RST-style silent nonexistence; clean-close is only a fallback for transports without `abort`. The "clean-close leaks a refused signal" trap is closed. (It was a latent trap, not a live hole — the live path uses `handleBeaconStream`.)

## Runbook — safe, functioning beacon (relay mode)

The relay is safe-by-default in code (ciphertext-only, noise-verified admission, 4 KB handshake cap, abort-on-refusal silent nonexistence, mDNS off, D-212 mode-agnostic) and is functioning in relay mode. Gateway mode stays OFF (max-security posture, S4 gate). These are the ordered steps from "code in the repo" to "a safe beacon running on a box."

- [x] 1. Code shipped — origin/main at 191a63e (re-test D-b1…D-b5 + two fixes: D-212 mode-agnostic, relay abort-first, caret pins; books closed). 64/64 tests, supply-chain law holds.
- [x] 2. Supply chain — deps exact-pinned (no carets/tilde in package.json or lockfile root), npm audit --offline 0 vulns (see the SUPPLY-CHAIN item above).
- [ ] 3. Generate config + hardened unit — run `swisd-beacon setup --config <path>` (the CLI writes the config template and prints the hardened systemd unit). Alternative once built: the cockpit setup wizard (Step 3, 12_SwISD-collection/SwISD-cockpit — cross-domain; point, do not copy).
- [ ] 4. Fill the hard law — swarmId (0x + 64 hex) and trustedPeers (base58 peer IDs). Without both, the beacon refuses to exist (config.ts; AGENTS §5 "honor the hard law").
- [ ] 5. Dedicated user — `useradd -r -s /usr/sbin/nologin swisd-beacon` (per the printed unit).
- [ ] 6. Install the hardened unit — save to /etc/systemd/system/swisd-beacon.service, adapt User=/ExecStart= to the install path, keep the listen port above 1024 (the unit needs no capabilities).
- [ ] 7. Enable + start — `systemctl enable --now swisd-beacon`; verify it is listening on the advertised addresses.
- [ ] 8. Verify the gate — untrusted peers refused (silent nonexistence), trusted peers admitted; the 4 KB handshake cap and abort-on-refusal hold (D-b2/D-b3/D-212).
- [x] 9. Gateway OFF — max-security posture; gateway accounting is a stub (S4, see the Open item above), must stay off.
- [ ] 10. Additional hardening (defense-in-depth, NOT prerequisites for a safe relay) — D-203 admission keys, D-208 budgets, D-206 systemd profile, D-202 mTLS, D-207 signed releases, D-209 key rotation. See the "Hardening implementation" section above; point, do not copy.

Note: steps 1–2 are done here; steps 3–8 execute at deploy time on the target box (the egress-less dev box cannot reach it). "Safe and functioning" (relay) holds now; D-203…D-209 are extra layers, not prerequisites.

## Hardening implementation (spec: specs/beacon-hardening-design-2026-11-28.md; decisions D-201…D-210 in GOSPEL.md)
- [ ] Admission key layer (D-203, D-204): per-device keys; handshake carries the admission key as bearer presentation over the noise-encrypted transport (scope per D-211 — existing implementation 7ed0e60 stands, no PAKE); verifier (salted hash) storage on beacon, never plaintext; rejection → silent `stream.abort()` (extends D-b3); extends `checkConnection`, does not replace D-b1 predicates. Unit tests: valid admitted, rejected/revoked silent drop, no plaintext at rest, challenge-replay rejected.
- [ ] Per-device budgets + rate limiting (D-208): connection limits at reverse-proxy/nftables layer, not in relay process; UsageRecord accounting pattern applied at admission; per-device concurrent cap + refill budget; over-budget → admission-time silent drop. Unit test: cap enforced at admission.
- [ ] systemd hardening profile (D-206): hardened beacon unit per spec §4.3 (DynamicUser, NoNewPrivileges, ProtectSystem=strict, ProtectHome, PrivateTmp, empty CapabilityBoundingSet, RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX, LoadCredential for identity key); admin/API surfaces bind 127.0.0.1 or tailnet only — scope the `/ip4/0.0.0.0` listen in `createBeaconNode` or firewall to the single relay port; Restart=on-failure with backoff. `setup` prints the updated unit.
- [x] E2E mTLS posture — unit gate (D-202): AEAD content-cipher tunnel (NOT literal `node:tls` mTLS) — `wrapTunnel(beacon: Duplex, key: Uint8Array): Duplex`, AES-256-GCM, frame `[4-byte bodyLen][12-byte nonce][ciphertext+16-byte tag]`, random 96-bit nonce/frame; pure `node:crypto`, zero new deps (D-004). Beacon ciphertext-only (`pipeStreams` UNCHANGED, backpressure-native, no content handling). Proven by test/tunnel.test.ts (real beacon + dedicated dialer gate + fake LLM): two-way round-trip + plaintext (`ping-payload`, request line) never on the beacon wire. 67/10/0, 4ecb5ee pushed (0/0 in sync). Unit gate DONE; literal mTLS-over-a-real-network = D-210-deferred (L57) — not closed here.
- [ ] Signed releases on the edge host (D-207): accept signed releases only (core sign-release.ts + OTA pipeline, core D-006); verification on boot; unsigned/failed verification = refuse to boot (same posture as `assertGateReady`); beacon-side boot-refusal test only — verification tests stay in core (point, don't copy).
- [ ] Key rotation support (D-209): out-of-band mint → verifier add → revoke old; overlap period with both verifiers valid; no content re-keying tied to admission rotation.
- [ ] Deploy runbook (D-201, D-205, D-208): public-edge deployment steps — relay-mode-only unit, gateway OFF, firewall single port / default-deny, proxy/nftables rate limits, verifier provisioning; topology per spec §1 (GPU box LAN-only, Pi dials out, no inbound ports on Pi/LAN).
- [ ] DEFERRED (D-210): Pi boot test of the systemd profile — needs real systemd + credentials on the target host; not hermetic, not CI-stable.
- [ ] DEFERRED (D-210): E2E mTLS integration test with a real tailnet/domain over a real network — deferred to deployment.

## Audit triage backlog (2026-11-28, recorded Low/Info — no tasks now)
- [ ] LOW (audit #8): gateway UsageRecords unbounded — cap/prune needed if gateway mode ever ships (S4).
- [ ] LOW (audit #10): `file:` deps + tsx in prod path — swap to built dist at release packaging.
- [ ] INFO (audit #12): handshake accept/reject micro-timing tell — accept as residual; D-205 silence covers clean channels, timing not worth fixing.

- [ ] Scaffold beacon library: package.json, tsconfig, src/ + test/ skeleton (node:test + tsx)
- [ ] Relay mode: boot libp2p node with relay transport, advertise over mDNS (LAN), circuit-relay for p2p stream
- [ ] Trusted-swarm gate: beacon boots only with a swarm ID + TrustRegistry; unknown swarm = silent nonexistence
- [ ] Gateway mode (flag): terminate + re-encrypt, per-device ACLs, usage accounting
- [ ] Tests: relay round-trip, untrusted-swarm refusal, gateway ACL enforcement, ciphertext-only relay guarantee

## End-device transport shim (beacon duplex → local HTTP)
- [ ] Client-side shim: pipe beacon duplex stream → local HTTP upstream `127.0.0.1:8000` (OpenAI-compatible llama-server / vLLM); opencode (SDK) request + reply ride this shim two-way over the internet. Beacon-side transport BUILT + COMMITTED — `connect()` (device, 632794b), `bridge` (pi-side, d3fcfb3), tunnel (D-202, 4ecb5ee) — and natively supports the transport: two-way, no payload size cap, backpressure/streaming, content-agnostic, no HTTP listener of its own (proven). Remaining blocker for opencode-over-the-internet: (a) device-side opencode SDK integration that USES `connect()` to route opencode's request+reply — OUTSIDE this beacon repo (different lane); (b) D-210-deferred real-network mTLS integration test (L57)
- [ ] Contract the shim implements: `connect()` from `src/client.ts` — simple connect for user servers
- [ ] Constraint: shim's device carries ledger-derived swarm credentials (swarmId `/^0x[0-9a-f]{64}$/`) and is present in TrustRegistry, or gate.ts drops it silently
- [ ] Framing (endpoints' job, not the beacon's): beacon is a raw byte-pipe (moves `Uint8Array`, no message framing); HTTP request/response + SSE streaming framing is the shim's job on both ends (pi-side + target-side)
- [ ] Encryption (endpoints' job, not the beacon's): beacon on a public website is ciphertext-only passthrough (moves bytes, does not encrypt); end-to-end TLS/mTLS (GOSPEL D-202) is the endpoints' job — beacon compromise yields ciphertext only (D-201/D-202)
- [ ] PREREQUISITE / blocker (gates opencode-over-the-internet): (a) beacon boot — swarmId + non-empty trustedPeers + target dialer (assertGateReady / D-201; open blocker, per ssh-swisd-pi.txt the pi's beacon "still needs swarm credentials to run"); (b) public-edge posture — firewall single port + default-deny, mDNS off → explicit beacon address (host:port / multiaddr) to the end device (D-201/D-208)
