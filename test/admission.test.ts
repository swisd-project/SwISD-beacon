// test/admission.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { AdmissionRegistry, mintDeviceKey, verifierOf } from '../src/admission.js';

test('mintDeviceKey returns 32-byte key as base64 + matching verifier', () => {
  const { deviceId, key, verifier } = mintDeviceKey('gpu-box');
  assert.equal(deviceId, 'gpu-box');
  assert.equal(Buffer.from(key, 'base64').length, 32);
  assert.equal(verifier, createHash('sha256').update(key, 'utf8').digest('hex'));
});

test('verifierOf is sha256 hex of the key', () => {
  assert.equal(verifierOf('any-key'), createHash('sha256').update('any-key', 'utf8').digest('hex'));
});

test('admit: valid key admitted, wrong key rejected, unknown device rejected', () => {
  const { deviceId, key, verifier } = mintDeviceKey('pi');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  assert.equal(reg.admit(deviceId, key), true);
  assert.equal(reg.admit(deviceId, 'wrong-key'), false);
  assert.equal(reg.admit('stranger', key), false);
  assert.equal(reg.admit('stranger', 'wrong'), false);
});

test('verifiers at rest are hashes — the registry never retains plaintext', () => {
  const { deviceId, key, verifier } = mintDeviceKey('dev');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const dump = JSON.stringify(reg.snapshot());
  assert.match(dump, new RegExp(verifier.slice(0, 12)));
  assert.ok(!dump.includes(key), 'plaintext key must not appear in registry state');
});

test('revoke: a revoked device is silently unknown', () => {
  const { deviceId, key, verifier } = mintDeviceKey('gone');
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  assert.equal(reg.admit(deviceId, key), true);
  reg.revoke(deviceId);
  assert.equal(reg.admit(deviceId, key), false);
});

test('fromRecord round-trips snapshot() losslessly', () => {
  const { deviceId, key, verifier } = mintDeviceKey('a');
  const reg = AdmissionRegistry.fromRecord([{ deviceId, verifier }]);
  assert.equal(reg.admit(deviceId, key), true);
  assert.deepEqual(reg.snapshot(), [{ deviceId, verifier }]);
});
