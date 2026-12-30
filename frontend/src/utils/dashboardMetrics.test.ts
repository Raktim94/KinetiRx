import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardSales, inventoryAttention, paymentTotals, dailyTrend, expectedDrawerCash } from './dashboardMetrics.ts';
import type { Medicine, SalesRecord, DailyRegister } from '../types';
const sale = (overrides: Partial<SalesRecord>) => ({ id: 'sale', date: '2026-12-29', mode: 'Cash', total: 100, ...overrides });
const med = (overrides: Partial<Medicine>) => ({ id: 'batch', name: 'Test medicine', stock: 5, expiry: '2027-01', ...overrides } as Medicine);
test('today ignores stale registers, past and future sales, and preserves zero totals', () => {
  const rows = [sale({ total: 0, amt: 999 }), sale({ id: 'other', date: '2026-12-28', total: 700 }), sale({ date: '2026-12-30', total: 500 })];
  assert.equal(dashboardSales(rows, { date: '2026-12-28', todaySell: 700 } as DailyRegister, '2026-12-29').total, 0);
  assert.equal(dashboardSales(rows, undefined, '2026-12-29').rows.length, 1);
});
test('invoice totals outrank collected-cash register totals and manual totals stay dated', () => {
  const register = { date: '2026-12-29', todaySell: 250 } as DailyRegister;
  assert.equal(dashboardSales([sale({})], register, '2026-12-29').total, 100);
  assert.equal(dashboardSales([], register, '2026-12-29').total, 250);
  assert.equal(dashboardSales([sale({})], register, '2026-12-30').total, 0);
});
test('batch alerts exclude services, sold-out batches and expiry outside the store horizon', () => {
  const items = [med({ id: 'expired', expiry: '2026-11' }), med({ id: 'garbled', expiry: '99/99' }), med({ id: 'current', expiry: '2026-12' }), med({ id: 'edge', expiry: '2027-03-31' }), med({ id: 'later', expiry: '2027-04-01' }), med({ id: 'service', isLabTest: true }), med({ id: 'untracked', trackStock: false }), med({ id: 'zero', stock: 0 }), med({ id: 'missing', expiry: '' })];
  const result = inventoryAttention(items, '2026-12-31', 10, 90);
  assert.deepEqual(result.expired.map(m => m.id), ['expired', 'garbled']);
  assert.deepEqual(result.expiring.map(m => m.id), ['current', 'edge']);
  assert.deepEqual(result.out.map(m => m.id), ['zero']);
  assert.deepEqual(result.missingExpiry.map(m => m.id), ['missing']);
});
test('low-stock threshold is configurable, positive-stock only', () => {
  const result = inventoryAttention([med({ stock: 0 }), med({ stock: 3 }), med({ stock: 6 })], '2026-12-29', 5);
  assert.equal(result.low.length, 1);
  assert.equal(result.out.length, 1);
});
test('payment totals use paid amounts and preserve custom methods without mixing debt', () => {
  assert.deepEqual(paymentTotals([sale({ mode: 'Card', paidAmount: 60, dueAmount: 40 }), sale({ mode: 'Mobile wallet', total: 80, dueAmount: 20 }), sale({ mode: 'Cash', paidAmount: 0, dueAmount: 100 })]), [{ name: 'Card', value: 60 }, { name: 'Mobile wallet', value: 60 }, { name: 'Cash', value: 0 }]);
});
test('seven-day history does not replace today with yesterday’s expenses', () => {
  const data = dailyTrend([sale({ date: '2026-12-29T12:00:00Z' })], [{ id: 'expense', date: '2026-12-29', cat: 'test', desc: '', amt: 12 }], [{ date: '2026-12-29', label: 'today' }], '2026-12-29', { date: '2026-12-28', expenses: 999 } as DailyRegister);
  assert.equal(data[0].expenses, 12);
  assert.equal(data[0].sales, 100);
});

test('legacy unpaid credit sales are not classified as received payments', () => { assert.equal(paymentTotals([sale({ mode: 'Due' })])[0].value, 0); });

test('drawer cash excludes UPI, card and bank receipts and preserves a deficit', () => {
  assert.equal(expectedDrawerCash({ prevBD: 5, todaySell: 130, phonePe: 10, cardSales: 100, expenses: 50, bankShift: 0 } as DailyRegister), -25);
  assert.equal(expectedDrawerCash(undefined), undefined);
});
test('an item reorder point overrides the store default', () => {
  const items = [med({ id: 'own', stock: 40, reorderPoint: 50 }), med({ id: 'default', stock: 40 })];
  assert.deepEqual(inventoryAttention(items, '2026-12-29', 10).low.map(m => m.id), ['own']);
});
test('fractional packs from loose dispensing still trigger reorder attention', () => {
  assert.equal(inventoryAttention([med({ stock: 0.5 })], '2026-12-29').low.length, 1);
});

test('drawer cash is unavailable for a day with unrecorded payments', () => {
  assert.equal(expectedDrawerCash({ prevBD: 5, todaySell: 130, unrecordedPayments: true } as DailyRegister), undefined);
});
