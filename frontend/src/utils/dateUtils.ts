import { displayLocale, getRegion } from './region.ts';

/**
 * Dynamic Date Utilities for Pharma Care Pro
 * Always uses the active system date rather than hardcoded dates.
 */

export const getTodayISODate = (): string => {
  const { timeZone } = getRegion();
  // en-CA formats as YYYY-MM-DD; the store's timezone decides the business day.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
};

export const getRelativeISODate = (daysOffset: number): string => {
  const [y, m, today] = getTodayISODate().split('-').map(Number);
  const d = new Date(y, m - 1, today);
  d.setDate(d.getDate() + daysOffset);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const getRelativeMonthYear = (monthsOffset: number): string => {
  const d = new Date();
  d.setDate(1); // 31 January + 1 month must be February, not March
  d.setMonth(d.getMonth() + monthsOffset);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
};

export const formatReadableDate = (isoDateStr?: string): string => {
  if (!isoDateStr) return '';
  try {
    const [y, m, d] = isoDateStr.split('-').map(Number);
    if (!y || !m || !d) return isoDateStr;
    const dateObj = new Date(y, m - 1, d);
    return dateObj.toLocaleDateString(displayLocale(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return isoDateStr;
  }
};

export const formatFullDateWithDay = (isoDateStr?: string): string => {
  // A bare YYYY-MM-DD parses as UTC and would show the previous day west of Greenwich.
  const d = isoDateStr ? new Date(`${isoDateStr.slice(0, 10)}T12:00:00`) : new Date();
  return d.toLocaleDateString(displayLocale(), {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
};

export const formatShortDayMonth = (isoDateStr?: string): string => {
  if (!isoDateStr) return '';
  try {
    const parts = isoDateStr.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}`;
    }
  } catch {}
  return isoDateStr;
};

/**
 * Returns past N days array of { date: YYYY-MM-DD, label: DD/MM } ending with today
 */
export const getPastNDays = (count: number = 7): Array<{ date: string; label: string }> => {
  const list: Array<{ date: string; label: string }> = [];
  for (let i = count - 1; i >= 0; i--) {
    const iso = getRelativeISODate(-i);
    list.push({
      date: iso,
      label: formatShortDayMonth(iso),
    });
  }
  return list;
};
