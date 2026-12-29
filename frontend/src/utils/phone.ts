import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/min';
import { getRegion } from './region.ts';

/**
 * Canonical E.164 form, or '' when the number is not valid. A number without a
 * + prefix is read in the store's country only; with no country configured it
 * is left unresolved rather than guessed.
 */
export function toE164(phone: string, country: string = getRegion().country): string {
  if (!phone) return '';
  const parsed = parsePhoneNumberFromString(phone, (country || undefined) as CountryCode | undefined);
  return parsed?.isValid() ? parsed.number : '';
}

/** Exact identity match: the same full number, never a shared suffix. */
export function samePhone(a: string, b: string, country?: string): boolean {
  const left = toE164(a, country);
  if (left) return left === toE164(b, country);
  const digits = (v: string) => (v || '').replace(/\D/g, '');
  return digits(a).length >= 7 && digits(a) === digits(b) && !toE164(b, country);
}

/** Digits for a wa.me link, or '' when a safe destination cannot be determined. */
export const whatsappNumber = (phone: string, country?: string): string => toE164(phone, country).slice(1);
