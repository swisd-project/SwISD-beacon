<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/AGENTS.md
- Description: Binder and entry point for the swisd-beacon domain — document map, workflow, conflict and update policy per project-standard.md.
- Input: The four supporting documents in this folder, project-standard.md (workspace root), the codebase.
- Output: Orientation for any agent working in this domain.
- Provides: The map and rules of engagement. Definitions, paths, decisions, and tasks live in the supporting documents.
-->

# AGENTS.md — SwISD-Beacon domain binder

## 1. Purpose and scope

Governs `SwISD-beacon`: the beacon library (dumb relay by default, flag-gated smart gateway) for SwISD device networking. Runnable: library + CLI (`bin/swisd-beacon.ts`), relay mode live; gateway mode OFF until S4 (see BACKLOG). Does not govern 12/13/14 or other folders; SwISD-wide shared laws are owned by core's gospel — this domain points, never copies.

## 2. Project goal

SwISD-Beacon connects end devices to a trusted swarm: relay mode (ciphertext-only passthrough), gateway mode (flag: terminate + re-encrypt, per-device ACLs, usage accounting), mDNS LAN advertise behind the `lan` flag (default off), trusted-swarm gate. What it is not: a UI, and not a P2P layer of its own — it depends on network (core gospel D-003).

## 3. Document map

| File | Domain | Read when |
| --- | --- | --- |
| `GOSPEL.md` | Beacon-domain law + pointers to the shared SwISD laws in 12_SwISD-collection/SwISD-core/mcp/GOSPEL.md | Always first. |
| `GUIDE.md` | Architecture: stack, layout, run/CLI recipes | Before adding or changing modules. |
| `FILETREE.md` | Actual tree: paths, module boundaries, naming | Before creating/moving files; diff after large changes. |
| `BACKLOG.md` | Work: tasks, state, open questions | Before starting any task; record state while working. |
| `TODO.md` | One-line pointer to BACKLOG | Never — go straight to BACKLOG. |
| `../SwISD-core/mcp/GOSPEL.md` | SwISD-wide law (keys, ledger integrity, dependency direction, test harness, README style, ops skin D-006) | Whenever a shared law matters. |

## 4. AI workflow

1. Analyze the prompt; identify the affected documents.
2. Binder first; read GOSPEL (and the core gospel it points to), then only the relevant documents.
3. Generate; flag conflicts; point instead of copy.

## 5. Do's and Don'ts

- Do: depend on network (core gospel D-003). Don't: restate shared laws here.
- Do: node:test + tsx tests for new code (core gospel D-004). Don't: add test dependencies.
- Do: honor the hard law — no trusted swarm, no boot (GOSPEL). Don't: hardcode paths outside FILETREE.
- Don't: enable gateway mode until S4 lands (BACKLOG).

## 6. Conflict resolution

Each document is the expert authority of its domain. If this domain's docs conflict with the shared law in core's gospel, the core gospel wins (canonical home). Remaining conflicts are flagged to the owner; no autonomous resolution.

## 7. Document update policy

After a major change, the agent proposes an update to the relevant document; the owner approves. Minor edits happen on explicit task.

## 8. Glossary pointers

| Term | Canonical location |
| --- | --- |
| Ledger key format, ledger integrity | SwISD-core GOSPEL D-001/D-002 |
| Dependency direction | SwISD-core GOSPEL D-003 |
| Test harness, README style | SwISD-core GOSPEL D-004/D-005 |
| Ops skin (systemd units) | SwISD-core GOSPEL D-006 — beacon unit is a scoped exception (owner-resolved) |
| Trusted-swarm gate, relay/gateway modes, D-b1…D-b5 drafts | GOSPEL; paths in FILETREE |

## 9. Pending reminders

- S4 gateway accounting stub — BACKLOG.
- TrustRegistry upgrade path — BACKLOG.
- D-006 boundary RESOLVED (owner): beacon keeps its own hardened systemd unit — scoped exception to core D-006.
- Gospel D-b1…D-b5 drafts await owner D-number approval — GOSPEL/BACKLOG.
