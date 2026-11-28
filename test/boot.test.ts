// 1. Relative path: test/boot.test.ts
// 2. Description: Tests for config validation and boot gating (no trusted swarm — no boot).
// 3. Expects: node:test + tsx (core gospel D-004).
// 4. Provides: Coverage for validateConfig, loadConfig, startBeacon refusal paths.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG, loadConfig, validateConfig } from '../src/config.js';
import { startBeacon } from '../src/boot.js';

const GOOD_SWARM_ID = `0x${'ab'.repeat(32)}`;

const goodConfig = {
  swarmId: GOOD_SWARM_ID,
  mode: 'relay',
  listenPort: 4411,
  trustedPeers: ['12D3KooWTestPeer'],
};

test('validateConfig: accepts a good config and fills defaults', () => {
  const c = validateConfig({ swarmId: GOOD_SWARM_ID, trustedPeers: ['12D3KooWTestPeer'] });
  assert.equal(c.swarmId, GOOD_SWARM_ID);
  assert.equal(c.mode, 'relay');
  assert.equal(c.listenPort, DEFAULT_CONFIG.listenPort);
  assert.deepEqual(c.trustedPeers, ['12D3KooWTestPeer']);
  assert.equal(c.lan, false, 'mDNS advertise defaults OFF — silent nonexistence');
});

test('validateConfig: empty/missing swarmId is a hard boot refusal', () => {
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, trustedPeers: ['p1'] }), /no trusted swarm/);
  assert.throws(() => validateConfig({ swarmId: '0xzz', trustedPeers: ['p1'] }), /swarmId/);
});

test('validateConfig: bad mode, bad port, bad peers, empty peers — all hard errors', () => {
  assert.throws(() => validateConfig({ ...goodConfig, mode: 'chatty' }), /mode/);
  assert.throws(() => validateConfig({ ...goodConfig, listenPort: 0 }), /listenPort/);
  assert.throws(() => validateConfig({ ...goodConfig, trustedPeers: [42] }), /trustedPeers/);
  assert.throws(() => validateConfig({ ...goodConfig, trustedPeers: [] }), /empty/);
});

test('validateConfig: malformed peer IDs are a hard error — no silent trust rot', () => {
  assert.throws(() => validateConfig({ ...goodConfig, trustedPeers: ['pi-1'] }), /malformed peer IDs/);
  assert.throws(() => validateConfig({ ...goodConfig, trustedPeers: ['12D3KooW trusted friend (copy this)'] }), /malformed peer IDs/);
  // Both real shapes pass: RSA (Qm…) and Ed25519 (12D3KooW…).
  validateConfig({ ...goodConfig, trustedPeers: ['QmYyQSo1c1Ym7orWQLYJ3rKwUWW9xhUYbnjcBVR5KnBWd'] });
  validateConfig({ ...goodConfig, trustedPeers: ['12D3KooWDpJ7m7Z6dJc9GQhTcLkcdSJVVAKFJr7FbjGq5Mtwn2d6'] });
});

test('loadConfig: valid file parses, missing file refuses with setup hint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swisd-beacon-'));
  const path = join(dir, 'beacon.config.json');
  writeFileSync(path, JSON.stringify(goodConfig));
  assert.equal(loadConfig(path).swarmId, GOOD_SWARM_ID);
  assert.throws(() => loadConfig(join(dir, 'nope.json')), /setup/);
});

test('loadConfig: corrupt JSON is a hard error, never a silent default boot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swisd-beacon-'));
  const path = join(dir, 'beacon.config.json');
  writeFileSync(path, '{swarmId: nope');
  assert.throws(() => loadConfig(path), /JSON/);
});

test('startBeacon: empty allowlist config is refused before anything binds', async () => {
  await assert.rejects(
    startBeacon({ swarmId: '', mode: 'relay', listenPort: 4411, trustedPeers: [] }),
    /trusted swarm/,
  );
});
