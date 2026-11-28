// test/budgets.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeviceBudgets } from '../src/admission.js';

test('budgets: up to max concurrent admitted, then silently over budget', () => {
  const budgets = new DeviceBudgets(2);
  assert.equal(budgets.tryAcquire('pi'), true);
  assert.equal(budgets.tryAcquire('pi'), true);
  assert.equal(budgets.tryAcquire('pi'), false); // over budget, silent
  assert.equal(budgets.tryAcquire('other'), true); // per-device, not global
});

test('budgets: release frees the slot', () => {
  const budgets = new DeviceBudgets(1);
  budgets.tryAcquire('pi');
  assert.equal(budgets.tryAcquire('pi'), false);
  budgets.release('pi');
  assert.equal(budgets.tryAcquire('pi'), true);
});

test('budgets: release without acquire is a no-op (hostile input)', () => {
  const budgets = new DeviceBudgets(1);
  budgets.release('pi');
  assert.equal(budgets.tryAcquire('pi'), true);
});
