import { confirmed, missingScanFields, scanned } from './stock.ts';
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

test('an incomplete or zero-value scanned line cannot become stock', () => {
  const line = { name: 'Synthetic', qty: 10, mrp: 30, batch: 'B1', exp: '2028-01' };
  assert.equal(missingScanFields(line, '2026-12-30'), '');
  assert.match(missingScanFields({ ...line, qty: 0, mrp: 0 }, '2026-12-30'), /quantity, MRP/);
  assert.match(missingScanFields({ ...line, batch: '', exp: '' }, '2026-12-30'), /batch.*expiry/);
  assert.match(missingScanFields({ ...line, exp: '31/31' }, '2026-12-30'), /readable expiry/);
  // Typed by a person: confirmed none. Written by a scan: not read.
  assert.equal(missingScanFields({ ...line, batch: 'N/A', exp: 'N/A' }, '2026-12-30'), '');
  assert.deepEqual([scanned('N/A'), confirmed('n/a'), confirmed(' B2 ')], ['', '', 'B2']);
});
