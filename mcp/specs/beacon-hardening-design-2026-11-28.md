<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/specs/beacon-hardening-design-2026-11-28.md
- Description: Hardening spec for the public-edge beacon deployment — untrusted relay posture, E2E mTLS, admission keys, systemd sandbox, signed releases.
- Input: Owner-locked design (2026-11-28), src/gate.ts, src/relay.ts, src/gateway.ts, src/libp2p.ts, mcp/GOSPEL.md, core gospel D-006, tailscale-transport-design-2026-11-27.md (format reference).
- Output: Approved design basis for implementation; locked-decision list for gospel lifting.
- Provides: Architecture, components, end-to-end data flow, error handling, testing strategy, D-pending decisions.
-->

# Beacon hardening — design spec (2026-11-28)

Status: owner-locked design, not yet implemented. Gospel D-numbers pending owner assignment.

Placement decision: spec lives in `12_SwISD-collection/SwISD-beacon/mcp/specs/` (created for it) — the beacon is the hardened artifact; the domain's documented docs home is `mcp/` (binder §3). No copies in 12/13; pointers only where stated.

## 1. Goal and non-goals

Goal: harden the beacon for a public-edge deployment carrying OpenAI-SDK traffic from a developer machine to an offline GPU box, so that compromise of the public beacon yields ciphertext only.

Topology (locked):
- Offline GPU computer — no internet, holds GPU access; talks only to the Pi over local LAN.
- Raspberry Pi — the ONLY LAN-side node with internet; dials OUT to the public beacon. No inbound ports on Pi/LAN.
- Public beacon — internet-facing relay host.
- Developer computer — opencode with the OpenAI SDK, dials the beacon over the web.

Non-goals (locked):
- No gateway mode on the edge host. Relay mode only; gateway stays OFF (GOSPEL law, S4 stub).
- No content inspection at the beacon. `pipeStreams` law unchanged: never read, buffer, or inspect payload bytes (src/relay.ts).
- No automatic respawn beyond systemd. Daemon crash → systemd restart with backoff; no supervisor of its own.
- No integration test with a real tailnet/domain in this spec — deferred to deployment.

## 2. Trust model

Locked, Option A: the public beacon is UNTRUSTED.

- Relay mode only, ciphertext-only. The beacon never terminates content TLS. Gateway mode forbidden on the public edge host.
- Content: end-to-end TLS with mutual TLS (mTLS) between the dev machine and the Pi-side endpoint, riding inside the relayed stream. The beacon shuttles ciphertext.
- Admission vs content are separate doors. The admission key layer is consistent with the untrusted model: the beacon validates a PROOF and holds only verifier material (hashes) — never content keys.

## 3. Architecture — defense-in-depth layers

Five layers, each independent:

1. E2E mTLS content — dev machine ↔ Pi-side endpoint; both sides present certificates; the beacon sees ciphertext only.
2. Beacon admission keys — per-device auth keys presented in the connection handshake; beacon validates HMAC challenge or PSK envelope against stored verifier hashes.
3. Silent nonexistence gate — rejected keys, unknown swarms, untrusted peers: `stream.abort()` / silent drop, never a clean close or error page (existing hard law, D-b3 draft, src/libp2p.ts `handleBeaconStream`).
4. systemd sandbox — hardened unit profile (§5).
5. Firewall — single port open at the edge host; everything else default-deny.

## 4. Components

### 4.1 Admission key layer (new)

- Per-device keys. One key per device; compromise/loss revokes one device only.
- Minting: keys are minted on the offline GPU box (most trusted machine) and distributed out-of-band. The beacon never mints.
- Handshake: the newline-JSON handshake (src/libp2p.ts `readHandshake`, 4 KB cap D-b2) gains an admission field. The beacon issues (or derives from the handshake) a challenge; the device answers with an HMAC over the challenge using its device key, or presents a PSK envelope. No key material travels on the wire.
- Verifier storage: beacon holds salted hashes of device keys only. Plaintext keys never at rest on the beacon.
- Rejection: unknown / invalid / revoked key → silent drop (`stream.abort()`), no error surface, consistent with `checkConnection` verdicts (src/gate.ts) and D-b3.
- Extension, not replacement: admission keys add a second predicate to the gate path (`checkConnection` + key proof); swarm-ID match and noise-verified peer identity (D-b1) remain in force.

### 4.2 Rate limiting

- Connection limits / rate limiting at the reverse proxy or nftables layer in front of the relay — NOT in the relay process.
- Per-device connection budgets: accounting pattern from Gateway (`UsageRecord`: deviceId, startedAt, bytesRelayed, endedAt — src/gateway.ts) applied to admission; per-device concurrent-connection cap and refill budget enforced at admission time.

### 4.3 systemd hardening profile (beacon unit)

Owner-resolved scoped exception to core D-006: beacon keeps its own hardened unit (GOSPEL pointer, BACKLOG D-006 entry). Profile:

```
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
CapabilityBoundingSet=        # empty
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LoadCredential=beacon-key:…   # beacon identity key, delivered by systemd, never a world-readable file
```

- Admin/API surfaces bind 127.0.0.1 or tailnet only — never 0.0.0.0. (Note: today `createBeaconNode` listens on `/ip4/0.0.0.0` — the hardened deployment must scope the listen address or firewall it to the single relay port.)
- Restart: `Restart=on-failure` with `RestartSec` backoff.

### 4.4 Supply chain

- The beacon accepts signed releases only. Signing via `sign-release.ts` + OTA delivery pipeline from core (core gospel D-006); verification on boot.
- Unsigned or failed-verification release = refuse to boot. Same refusal posture as `assertGateReady`.
- Verification tests already exist in core — point, don't copy (one fact, one owner).

### 4.5 Untouched mechanisms (referenced, not changed here)

- `assertGateReady` / `checkConnection` (src/gate.ts) — boot gate + per-connection verdicts; admission keys extend the latter.
- `relayConnection` / `pipeStreams` / `pipeDuplex` (src/relay.ts) — ciphertext-only piping, backpressure-native.
- `HANDSHAKE_MAX_BYTES` = 4096, abort on exceed (src/libp2p.ts, D-b2).
- Gateway stays OFF until S4 (src/gateway.ts class doc owns rationale).

## 5. Data flow — one OpenAI-SDK request, end to end

1. opencode (dev machine) issues an OpenAI-SDK call. The SDK's HTTP request is wrapped in an E2E TLS session with mTLS: dev machine presents a client cert, Pi-side endpoint presents its cert; both verify.
2. Dev machine → public beacon over the web: the TLS records are the payload of the beacon relay connection. Handshake first: swarm ID + device admission key proof (HMAC challenge / PSK envelope). Beacon validates the proof against stored verifier hashes.
3. At the beacon: admitted → `pipeDuplex` shuttles bytes; rejected → silent `stream.abort()`. What the beacon SEES: connection metadata, device identity (verifier match), traffic volume/timing. What it CANNOT see: URLs, prompts, completions, headers, keys — all inside the E2E TLS.
4. Beacon → Raspberry Pi: Pi dialed OUT to the beacon; the connection is that outbound session's relayed stream. No inbound ports on Pi/LAN involved.
5. Pi → GPU box over LAN: Pi-side endpoint terminates the E2E TLS, forwards plaintext to the GPU box's local endpoint over the trusted LAN only. The GPU box has no internet; it serves LAN only.
6. Response returns the same path: GPU box → LAN → Pi → E2E TLS re-encrypt → outbound session → beacon (ciphertext relay) → dev machine. mTLS verifies both directions throughout.

Hop visibility table:

| Hop | Sees | Cannot see |
| --- | --- | --- |
| Beacon | connection metadata, device admission identity (hash match), volumes/timing | any content — E2E TLS ciphertext only |
| Pi | plaintext inside its TLS endpoint (it is the E2E endpoint) | nothing hidden from it — it IS the trusted LAN gateway |
| GPU box | local LAN traffic + its own serving | internet; no route exists |
| Firewall/proxy in front | IPs, rates, ports | content |

## 6. Error handling

| Failure | Handling |
| --- | --- |
| Unknown / invalid / revoked admission key | Silent drop — `stream.abort()`, no error page (D-b3 posture). |
| Key rotation | Mint new key on GPU box, distribute out-of-band, add verifier to beacon; revoke old verifier. Overlap period: both verifiers valid. No content re-keying needed — admission and content are separate doors. |
| Daemon crash | systemd restart with backoff. No respawn beyond systemd. |
| E2E TLS failure (cert mismatch, handshake fail) | Client-visible failure only at the dev machine/Pi endpoint. The beacon does not signal, log content, or differentiate — it shuttles bytes that fail to decrypt elsewhere. |
| Unsigned / failed-verification release | Refuse to boot. |
| Handshake > 4 KB | Existing abort path (D-b2) — unchanged. |
| Per-device budget exceeded | Admission-time refusal → silent drop. |

## 7. Testing strategy

- Unit (node:test + tsx, core gospel D-004; no new test deps):
  - Key admission: valid key admitted; rejected key silent drop; revoked key silent drop.
  - Verifier storage: hashes only at rest — test asserts no plaintext key material in stored state.
  - Handshake challenge: challenge → HMAC proof → verify; replayed/stale challenge rejected.
  - Per-device budget: cap enforced at admission.
- Signed-release verification: already tested in core — point, don't copy; beacon-side boot-refusal test only.
- systemd profile: validated by a boot test on the Pi — **deferred to deployment** (needs real systemd + credentials on the target host; not hermetic, not CI-stable).
- E2E mTLS + real beacon over real network: deferred with the deployment integration test (non-goals).

## 8. Locked decisions (for GOSPEL; D-numbers pending owner)

- D-pending-1: Public-edge beacon is UNTRUSTED — relay mode only, ciphertext-only; it never terminates content TLS. Gateway mode is forbidden on the public edge host.
- D-pending-2: Content encryption is end-to-end TLS with mTLS between dev machine and Pi-side endpoint; the beacon shuttles ciphertext only. Beacon compromise yields encrypted traffic only.
- D-pending-3: Admission keys are a separate door from content: per-device keys, proof-of-key (HMAC challenge or PSK envelope) validated at handshake; the beacon holds verifier hashes only, never content keys or plaintext device keys.
- D-pending-4: Keys are minted on the offline GPU box (most trusted machine) and distributed out-of-band; per-device keys enable individual revocation.
- D-pending-5: Rejected keys, unknown swarms, untrusted peers → silent nonexistence (abort/drop), never a clean close or error page. Extends the existing hard law to the admission layer.
- D-pending-6: Beacon unit hardening profile: DynamicUser=yes, NoNewPrivileges=yes, ProtectSystem=strict, ProtectHome=yes, PrivateTmp=yes, empty CapabilityBoundingSet, RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX, LoadCredential for the identity key; admin/API surfaces bind 127.0.0.1 or tailnet only, never 0.0.0.0. (Scoped exception to core D-006, owner-resolved.)
- D-pending-7: The beacon accepts signed releases only (core sign-release.ts + OTA pipeline); verification on boot; unsigned = refuse to boot.
- D-pending-8: Connection rate limiting lives at the reverse proxy / nftables layer in front of the relay, not in the beacon process; per-device connection budgets use the Gateway accounting pattern (UsageRecord fields) applied at admission.
- D-pending-9: Key rotation = out-of-band mint → verifier add → revoke old; overlap period allowed. No content re-keying triggered by admission rotation.
- D-pending-10: Integration testing with a real tailnet/domain and a Pi boot test of the systemd profile are deferred to deployment; unit tests above are the shipped gate.
