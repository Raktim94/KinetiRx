import type { DailyRegister, ExpenseRecord, Medicine, SalesRecord } from '../types';

const amount = (value: unknown): number => Number.isFinite(Number(value)) ? Number(value) : 0;
export const saleTotal = (sale: SalesRecord) => amount(sale.total ?? sale.amt);
export const saleDate = (sale: SalesRecord) => sale.date.slice(0, 10);
export const trackedMedicines = (medicines: Medicine[]) => medicines.filter(m => m.trackStock !== false && !m.isLabTest && m.itemType !== 'lab_test');

export function dashboardSales(sales: SalesRecord[], register: DailyRegister | undefined, today: string) {
  const rows = sales.filter(s => saleDate(s) === today);
  const currentRegister = register?.date === today ? register : undefined;
  // The dated register supports manual daily totals; never borrow an older register.
  const total = rows.length ? rows.reduce((sum, s) => sum + saleTotal(s), 0)
    : currentRegister?.todaySell ?? currentRegister?.totalSales ?? 0;
  return { rows, total: amount(total), currentRegister };
}

export function inventoryAttention(medicines: Medicine[], today: string, lowStockThreshold = 10) {
  const items = trackedMedicines(medicines);
  const month = today.slice(0, 7);
  const [year, monthNumber] = month.split('-').map(Number);
  // Anchor on day 1 so month-end rollover cannot extend the six-month window.
  const cutoffDate = new Date(year, monthNumber - 1 + 6, 1);
  const cutoff = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, '0')}`;
  const withStock = items.filter(m => amount(m.stock) > 0);
  const validExpiry = (m: Medicine) => /^\d{4}-(0[1-9]|1[0-2])(?:-\d{2})?$/.test(m.expiry || '');
  return {
    items,
    expired: withStock.filter(m => validExpiry(m) && m.expiry.slice(0, 7) < month),
    expiring: withStock.filter(m => validExpiry(m) && m.expiry.slice(0, 7) >= month && m.expiry.slice(0, 7) <= cutoff),
    low: items.filter(m => amount(m.stock) > 0 && amount(m.stock) <= lowStockThreshold),
    out: items.filter(m => amount(m.stock) <= 0),
    missingExpiry: withStock.filter(m => !validExpiry(m)),
  };
}

export function paymentTotals(sales: SalesRecord[]) {
  const totals = new Map<string, number>();
  for (const sale of sales) {
    const total = saleTotal(sale);
    const due = amount(sale.dueAmount);
    const paid = sale.paidAmount === undefined
      ? (sale.mode?.toLowerCase() === 'due' ? 0 : total - due)
      : amount(sale.paidAmount);
    const label = sale.mode?.trim() || 'Unspecified';
    totals.set(label, (totals.get(label) ?? 0) + paid);
  }
  return [...totals].map(([name, value]) => ({ name, value }));
}

export function dailyTrend(sales: SalesRecord[], expenses: ExpenseRecord[], dates: {date: string; label: string}[], today: string, register?: DailyRegister) {
  return dates.map(day => ({
    ...day,
    sales: dashboardSales(sales, register, day.date).total,
    expenses: day.date === today && register?.date === today
      ? amount(register.expenses ?? register.totalExpenses)
      : expenses.filter(e => e.date.slice(0, 10) === day.date).reduce((sum, e) => sum + amount(e.amt), 0),
  }));
}

export function expectedDrawerCash(sales: SalesRecord[], register?: DailyRegister): number | undefined {
  if (!register) return undefined;
  const cashReceipts = sales.length
    ? paymentTotals(sales).filter(p => /cash/i.test(p.name) || p.name === 'Partial').reduce((sum, p) => sum + p.value, 0)
    : amount(register.cashSales);
  return amount(register.prevBD ?? register.openingCash) + cashReceipts
    - amount(register.expenses ?? register.totalExpenses) - amount(register.bankShift);
}
