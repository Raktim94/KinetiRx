import { expiryState, normalizeExpiry } from './checkout.ts';

interface Batch {
  name: string;
  batch?: string;
  expiry?: string;
  tabsPerStrip?: number;
}

const clean = (s?: string) => (s || '').trim().replace(/\s+/g, ' ').toLowerCase();

export const sameProduct = (a: Batch, b: Batch) => clean(a.name) === clean(b.name);

/**
 * One stock row is one batch. Incoming stock tops up a row only when it is the
 * same product, batch, expiry and pack size; otherwise old stock would take
 * the new expiry, or one medicine would be counted as another.
 */
export function sameBatch(existing: Batch, incoming: Batch): boolean {
  if (!sameProduct(existing, incoming) || clean(existing.batch) !== clean(incoming.batch)) return false;
  if (incoming.tabsPerStrip && existing.tabsPerStrip && incoming.tabsPerStrip !== existing.tabsPerStrip) return false;
  const expiry = normalizeExpiry(incoming.expiry);
  // A blank expiry on a known batch keeps the recorded one.
  return expiry === normalizeExpiry(existing.expiry) || (!expiry && !!clean(incoming.batch));
}

/** The batch a scan should sell: sellable stock first, then earliest expiry. */
export function pickBatch<T extends Batch & { stock: number; recalled?: boolean; isLabTest?: boolean; trackStock?: boolean }>(
  matches: T[],
  today: string
): T | undefined {
  const blocked = (m: T) => !!m.recalled || (!m.isLabTest && ['expired', 'invalid'].includes(expiryState(m.expiry, today)));
  const empty = (m: T) => m.trackStock !== false && !m.isLabTest && !(m.stock > 0);
  const rank = (m: T) => (blocked(m) ? 2 : empty(m) ? 1 : 0);
  return [...matches].sort(
    (a, b) => rank(a) - rank(b) || (normalizeExpiry(a.expiry) || '9999').localeCompare(normalizeExpiry(b.expiry) || '9999')
  )[0];
}

const NONE = /^\s*n\/?a\s*$/i;

/** A scan writes N/A for "not on the bill": that is not a reading. */
export const scanned = (v: string | undefined) => (NONE.test(v || '') ? '' : (v || '').trim());

/** Someone typing N/A confirms there is none; a blank was never read. */
export const confirmed = (v: string | undefined) => (NONE.test(v || '') ? '' : (v || '').trim());

/** What a scanned line still needs before it may become stock. */
export function missingScanFields(
  item: { name: string; qty: number; mrp: number; batch: string; exp: string },
  today: string,
): string {
  return [
    !item.name.trim() && 'name',
    !(Number(item.qty) > 0) && 'quantity',
    !(Number(item.mrp) > 0) && 'MRP',
    !(item.batch || '').trim() && 'a batch (type N/A if it has none)',
    !(item.exp || '').trim() ? 'an expiry (type N/A if it has none)'
      : expiryState(item.exp, today) === 'invalid' && 'a readable expiry',
  ].filter(Boolean).join(', ');
}
