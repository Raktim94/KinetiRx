import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell } from './csvCell.ts';
import { formatAmount, setRegion } from './region.ts';
import { samePhone, toE164, whatsappNumber } from './phone.ts';
import { temporaryPassword } from './random.ts';
import { billTotals, expiryState, settle } from './checkout.ts';

test('spreadsheet formulas are neutralised and numbers are left alone', () => {
  for (const bad of ['=1+1', '+SUM(A1)', '-cmd', '@x', '\tx', '  =1+1', '\n=1+1', '＝1+1']) assert.equal(csvCell(bad)[1], "'");
  assert.equal(csvCell('-12.50'), '"-12.50"');
  for (const text of ['Zoë Müller', 'রক্তিম', '10% off']) assert.equal(csvCell(text), `"${text}"`);
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
});

test('amounts follow the currency precision', () => {
  setRegion({ currency: 'JPY' });
  assert.equal(formatAmount(1234.4), '1234');
  setRegion({ currency: 'KWD' });
  assert.equal(formatAmount(1.2), '1.200');
  setRegion({ currency: 'INR' });
});

test('phone numbers resolve by country and are never matched by suffix', () => {
  assert.equal(toE164('98765 43210', 'IN'), '+919876543210');
  assert.equal(toE164('(212) 555-0123', 'US'), '+12125550123');
  assert.equal(toE164('07400 123456', 'GB'), '+447400123456');
  assert.equal(toE164('9841234567', 'NP'), '+9779841234567');
  assert.equal(toE164('050 123 4567', 'AE'), '+971501234567');
  assert.equal(whatsappNumber('9876543210', ''), '');
  assert.equal(samePhone('9876543210', '+91 98765 43210', 'IN'), true);
  assert.equal(samePhone('+1 212 555 0123', '2125550123', 'IN'), false);
});

test('tax, tender and expiry rules', () => {
  const cart = [{ cartId: 'a', name: 'x', qty: 2, price: 50, gst: 10, unitType: 'strip' as const }];
  assert.equal(billTotals(cart, 0, true).total, 100);
  assert.equal(billTotals(cart, 0, false).total, 110);
  assert.equal(settle(100, 'cash', 120, 0).change, 20);
  assert.equal(settle(100, 'cash', 40, 0).due, 60);
  assert.equal(expiryState('2026-11', '2026-12-30', 90), 'expired');
  assert.equal(expiryState('2026-12', '2026-12-30', 90), 'near');
});

test('temporary passwords are long, unambiguous and do not repeat', () => {
  const made = new Set(Array.from({ length: 500 }, temporaryPassword));
  assert.equal(made.size, 500);
  for (const password of made) assert.match(password, /^[A-HJ-NP-Za-kmnp-z2-9]{14}$/);
});

test('a return on its own can be saved', () => {
  assert.equal(settle(-32.5, 'cash', '').error, '');
  assert.equal(settle(-32.5, 'upi', '').error, '');
  assert.equal(settle(0, 'cash', '').error, '');
  assert.notEqual(settle(10, 'cash', '', 11).error, '');
});
