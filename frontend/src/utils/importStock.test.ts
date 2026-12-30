import test from 'node:test';
import assert from 'node:assert/strict';
import { mapRowsToMedicines } from './importStock.ts';

const row = (extra: Record<string, string> = {}) => ({ Name: 'Synthetic', MRP: '30', ...extra });

test('money written with thousands separators is read in full', () => {
  const [m] = mapRowsToMedicines([row({ MRP: '1,200.50', 'Purchase Rate': '1,000' })]).medicines;
  assert.deepEqual([m.mrp, m.rate], [1200.5, 1000]);
});

test('a missing batch and expiry stay unknown', () => {
  const [m] = mapRowsToMedicines([row()]).medicines;
  assert.deepEqual([m.batch, m.expiry, m.stock], ['', '', 0]);
});

test('fractional stock is kept and bad values are rejected, not guessed', () => {
  assert.equal(mapRowsToMedicines([row({ Stock: '7.5' })]).medicines[0].stock, 7.5);
  for (const bad of [{ Stock: '-1' }, { MRP: '12abc' }, { 'Purchase Rate': '-5' }, { 'GST %': 'x' }, { Expiry: '31/12/2027' }]) {
    const out = mapRowsToMedicines([row(bad as unknown as Record<string, string>)]);
    assert.equal(out.medicines.length, 0, JSON.stringify(bad));
    assert.equal(out.errors.length, 1);
  }
});
