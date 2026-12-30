// Till-side preview of POST /api/checkout. The server recomputes everything and
// refuses the sale if its total differs from what was shown here.
import { currencyDigits, roundMoney } from './region.ts';

export interface BillLine {
  unitType?: 'strip' | 'loose' | 'return';
  qty: number;
  mrp?: number;
  price: number;
  tabsPerStrip?: number;
  gst?: number;
  /** Return lines: what will be refunded, as a positive amount. */
  refund?: number;
}

export function lineGross(line: BillLine): number {
  if (line.unitType === 'return') return -(line.refund ?? 0);
  const mrp = line.mrp ?? line.price;
  if (line.unitType === 'loose') return roundMoney((mrp * line.qty) / Math.max(1, Math.round(line.tabsPerStrip || 1)));
  return roundMoney(mrp * line.qty);
}

export function billTotals(cart: BillLine[], discountPercent: number, pricesIncludeTax = true) {
  const scale = 10 ** currencyDigits();
  const sold = cart.filter(l => l.unitType !== 'return');
  const minor = sold.map(l => Math.round(lineGross(l) * scale));
  const subtotal = minor.reduce((a, b) => a + b, 0);
  const discount = Math.round((subtotal * discountPercent) / 100);
  let running = 0;
  let total = 0;
  sold.forEach((line, i) => {
    const before = subtotal ? Math.round((discount * running) / subtotal) : 0;
    running += minor[i];
    let net = minor[i] - ((subtotal ? Math.round((discount * running) / subtotal) : 0) - before);
    if (!pricesIncludeTax) net += Math.round((net * (line.gst || 0)) / 100);
    total += net;
  });
  const refund = cart.reduce((sum, l) => sum + (l.unitType === 'return' ? Math.round((l.refund ?? 0) * scale) : 0), 0);
  return { subtotal: subtotal / scale, discount: discount / scale, refund: refund / scale, total: (total - refund) / scale };
}

/** Change to hand back and amount left on credit for what the customer gave. */
export function settle(total: number, method: string, received: number | '', split = 0) {
  const owed = roundMoney(Math.max(0, total - split));
  if (method === 'due') return { paid: 0, change: 0, due: Math.max(0, total), error: '' };
  const given = received === '' ? owed : Math.max(0, received);
  return {
    paid: roundMoney(Math.min(given, owed) + split),
    change: method === 'cash' ? roundMoney(Math.max(0, given - owed)) : 0,
    due: roundMoney(Math.max(0, owed - given)),
    error:
      split > 0 && split > total ? 'The second payment is more than the bill.'
      : method !== 'cash' && given > owed ? 'Only cash can be more than the bill total.'
      : '',
  };
}

export type ExpiryState = 'expired' | 'near' | 'ok' | 'unknown' | 'invalid';

/**
 * Returns YYYY-MM or YYYY-MM-DD. Packs print MM/YY, and the 1.6.x scanner
 * stored that unchanged. A placeholder ('', 'N/A') means unknown; unreadable
 * text is returned unchanged so they can be flagged. Mirrors the server.
 */
export function normalizeExpiry(raw: string | undefined): string {
  const s = (raw || '').trim();
  if (/^(-*|n\/?a)$/i.test(s)) return '';
  const m = /^(0?[1-9]|1[0-2])\s*[/-]\s*(\d{2}|\d{4})$/.exec(s);
  return m ? `${m[2].length === 2 ? '20' : ''}${m[2]}-${m[1].padStart(2, '0')}` : s;
}

/** today and expiry are calendar dates; a YYYY-MM expiry lasts to month end. */
export function expiryState(expiry: string | undefined, today: string, warnDays = 90): ExpiryState {
  const match = /^(\d{4})-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?$/.exec(normalizeExpiry(expiry));
  if (!match) return normalizeExpiry(expiry) ? 'invalid' : 'unknown';
  const [, y, m, d] = match;
  const last = Date.UTC(Number(y), d ? Number(m) - 1 : Number(m), d ? Number(d) : 0);
  const [ty, tm, td] = today.split('-').map(Number);
  const days = Math.round((last - Date.UTC(ty, tm - 1, td)) / 86_400_000);
  return days < 0 ? 'expired' : days <= warnDays ? 'near' : 'ok';
}
