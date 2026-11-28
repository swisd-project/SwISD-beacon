<!--
- Path: 12_SwISD-collection/SwISD-beacon/mcp/GUIDE.md
- Description: Architecture of swisd-beacon — stack, concepts, module conventions.
- Input: The codebase, GOSPEL.md, and the shared laws in ../12_swisd-core/mcp/GOSPEL.md.
- Output: Concepts, module layout, build/test recipes.
- Provides: The canonical architecture reference for swisd-beacon.
-->

# SwISD-Beacon guide

- Node 22+, strict ESM, TypeScript.
- Install: `npm install` (pulls swisd-network via `file:../13_swisd-network`). Build: `npm run build` (tsc → dist/). Test: `npm test` (`node --import tsx --test test/*.test.ts`).
- Layout: `src/` (relay, gateway, mdns, trust gate) + `test/`. Entry: `src/index.ts` barrel.
- Dependency direction: beacon → network → core (canonical: 12_swisd-core GOSPEL D-003).
- New module: `src/<name>/index.ts` + export in `src/index.ts` + `./<name>` entries in package.json exports.
- New code needs a test in `test/` (harness law: 12_swisd-core GOSPEL D-004).
- Hard law: no trusted swarm = no boot. See mcp/GOSPEL.md.
