import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeNew, syncFrom } from './salesSync.ts';

const a = { id: 'a', createdAt: '2026-01-01T10:00:00Z' };
const b = { id: 'b', createdAt: '2026-01-01T11:00:00Z' };

test('new sales are added once', () => {
  assert.deepEqual(mergeNew([a], [b, a], 2), [b, a]);
});

test('a history that no longer matches the server is reloaded', () => {
  assert.equal(mergeNew([a, b], [], 1), null);
});

test('an empty or undated history is loaded in full', () => {
  assert.equal(syncFrom([]), null);
  assert.equal(syncFrom([{ id: 'x' }]), null);
  assert.equal(syncFrom([a]), '2026-01-01T09:55:00.000Z');
});
