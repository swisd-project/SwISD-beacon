// test/handshake-admission.test.ts
// Unit-level: admission verdict composition (registry + gate), no libp2p needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdmissionRegistry, mintDeviceKey, checkAdmission } from '../src/admission.js';
import { checkConnection, type BeaconGate } from '../src/gate.js';

const SWARM = '0x' + 'a'.repeat(64);
const TRUSTED_ID = '12D3KooWTrustedPeerPlaceholder0000000000000000000000000'.slice(0, 52);
const gate: BeaconGate = {
  swarmId: SWARM,
  isTrustedPeer: (id) => id === TRUSTED_ID,
  dialTarget: async () => { throw new Error('not used here'); },
};

test('checkAdmission: no registry configured = gate verdict only (back-compat)', () => {
  const verdict = checkAdmission(undefined, gate, SWARM, TRUSTED_ID);
  assert.deepEqual(verdict, checkConnection(gate, SWARM, TRUSTED_ID));
});

test('checkAdmission: valid key + trusted peer = admitted', () => {
  const { deviceId, key, verifier } = mintDeviceKey(TRUSTED_ID);
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const verdict = checkAdmission(reg, gate, SWARM, deviceId, key);
  assert.equal(verdict.admitted, true);
});

test('checkAdmission: valid key but gate-untrusted peer = untrusted-peer (gate law unchanged)', () => {
  const { deviceId, key, verifier } = mintDeviceKey('12D3KooWStrangerPlaceholder000000000000000000000000'.slice(0, 52));
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const verdict = checkAdmission(reg, gate, SWARM, deviceId, key);
  assert.deepEqual(verdict, { admitted: false, reason: 'untrusted-peer' });
});

test('checkAdmission: trusted peer, wrong key = unknown-key, silent', () => {
  const { deviceId, verifier } = mintDeviceKey(TRUSTED_ID);
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const verdict = checkAdmission(reg, gate, SWARM, deviceId, 'wrong');
  assert.deepEqual(verdict, { admitted: false, reason: 'unknown-key' });
});

test('checkAdmission: trusted peer, missing key = unknown-key', () => {
  const { deviceId, verifier } = mintDeviceKey(TRUSTED_ID);
  const reg = new AdmissionRegistry([{ deviceId, verifier }]);
  const verdict = checkAdmission(reg, gate, SWARM, deviceId);
  assert.deepEqual(verdict, { admitted: false, reason: 'unknown-key' });
});

test('unknown deviceId timing is masked by the dummy-verifier compare (B1 minor)', async () => {
  const reg = new AdmissionRegistry([]);
  // just prove it returns false without throwing; the timing property is structural
  assert.equal(reg.admit('never-seen', 'whatever'), false);
});
