// The store's currency, locale, timezone and phone country, taken from the
// saved settings so every screen formats the same way whatever the browser is.
export interface Region {
  currency: string;
  locale: string;
  timeZone: string;
  country: string;
  reorderPoint: number;
  expiryWarningDays: number;
}

let region: Region = { currency: 'INR', locale: '', timeZone: '', country: 'IN', reorderPoint: 10, expiryWarningDays: 90 };

const SYMBOL_CODES: Record<string, string> = { '₹': 'INR', $: 'USD', '€': 'EUR', '£': 'GBP', '৳': 'BDT' };

export function setRegion(cfg: { currency?: string; locale?: string; timezone?: string; country?: string; defaultReorderPoint?: number; expiryWarningDays?: number }): void {
  const raw = (cfg.currency || '').trim();
  const currency = SYMBOL_CODES[raw] || (/^[A-Za-z]{3}$/.test(raw) ? raw.toUpperCase() : 'INR');
  region = {
    currency,
    reorderPoint: cfg.defaultReorderPoint ?? 10,
    expiryWarningDays: cfg.expiryWarningDays ?? 90,
    locale: cfg.locale || '',
    timeZone: cfg.timezone || '',
    // Installations from before the country setting were India-only.
    country: (cfg.country || (currency === 'INR' ? 'IN' : '')).toUpperCase(),
  };
}

export const getRegion = (): Region => region;
export const displayLocale = (): string | undefined => region.locale || undefined;

export function currencyDigits(): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: region.currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** Plain fixed-decimal text in the store currency's precision (parsable, no grouping). */
export const formatAmount = (value: number): string => (Number(value) || 0).toFixed(currencyDigits());

export const roundMoney = (value: number): number => Number(formatAmount(value));
