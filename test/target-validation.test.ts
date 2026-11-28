// test/target-validation.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAdmission } from '../src/admission.js';
import { mintDeviceKey, AdmissionRegistry } from '../src/admission.js';
import type { BeaconGate } from '../src/gate.js';

const SWARM = '0x' + 'a'.repeat(64);
const TRUSTED = '12D3KooWTrustedPeerPlaceholder0000000000000000000000000'.slice(0, 52);
const STRANGER = '12D3KooWStrangerPlaceholder00000000000000000000000000'.slice(0, 52);
const gate: BeaconGate = {
  swarmId: SWARM,
  isTrustedPeer: (id) => id === TRUSTED,
  dialTarget: async () => { throw new Error('not used here'); },
};

test('trusted requestor + trusted target = admitted', () => {
  const { deviceId, key, verifier } = mintDeviceKey(TRUSTED);
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const v = checkAdmission(reg, gate, SWARM, TRUSTED, key, TRUSTED);
  assert.equal(v.admitted, true);
});

test('trusted requestor + UNTRUSTED target = untrusted-target, silent (D-212)', () => {
  const { deviceId, key, verifier } = mintDeviceKey(TRUSTED);
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const v = checkAdmission(reg, gate, SWARM, TRUSTED, key, STRANGER);
  assert.deepEqual(v, { admitted: false, reason: 'untrusted-target' });
});

test('no registry + untrusted target = refused (target check independent of key layer)', () => {
  const v = checkAdmission(undefined, gate, SWARM, TRUSTED, undefined, STRANGER);
  assert.deepEqual(v, { admitted: false, reason: 'untrusted-target' });
});

test('untrusted requestor keeps gate precedence (gate verdict first)', () => {
  const v = checkAdmission(undefined, gate, SWARM, STRANGER, undefined, STRANGER);
  assert.deepEqual(v, { admitted: false, reason: 'untrusted-peer' });
});
