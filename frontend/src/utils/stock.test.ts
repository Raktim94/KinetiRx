import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expiryState, normalizeExpiry } from './checkout.ts';
import { pickBatch, sameBatch } from './stock.ts';

const row = (name: string, batch: string, expiry: string, extra = {}) => ({ name, batch, expiry, stock: 5, ...extra });

test('printed expiry formats are read, so old scans still block expired stock', () => {
  assert.equal(normalizeExpiry('04/27'), '2027-04');
  assert.equal(normalizeExpiry('4-2027'), '2027-04');
  assert.equal(normalizeExpiry('N/A'), '');
  assert.equal(expiryState('04/25', '2026-12-30'), 'expired');
  assert.equal(expiryState('13/27', '2026-12-30'), 'invalid');
});

test('stock tops up only the same batch of the same medicine', () => {
  const held = row('Crocin 500', 'B1', '2027-01');
  assert.ok(sameBatch(held, row('crocin  500', 'b1', '01/27')));
  assert.ok(sameBatch(held, row('Crocin 500', 'B1', '')));
  assert.ok(!sameBatch(held, row('Dolo 650', 'B1', '2027-01')), 'shared batch number is not the same medicine');
  assert.ok(!sameBatch(held, row('Crocin 500', 'B2', '2028-01')), 'a new batch keeps its own expiry');
  assert.ok(!sameBatch(held, row('Crocin 500', 'B1', '2028-01')));
  assert.ok(!sameBatch(row('X', '', '2027-01'), row('X', '', '')));
});

test('a scan picks the earliest sellable batch', () => {
  const picked = pickBatch(
    [
      row('X', 'late', '2028-01'),
      row('X', 'expired', '2025-01'),
      row('X', 'recalled', '2027-01', { recalled: true }),
      row('X', 'empty', '2027-02', { stock: 0 }),
      row('X', 'first', '2027-03'),
    ],
    '2026-12-30'
  );
  assert.equal(picked?.batch, 'first');
});
