/**
 * Rwandan phone numbers. We accept the formats people actually type
 * (0788 123 456, 788123456, +250 788 123 456, 250788123456) and always store
 * one normalised form: +2507XXXXXXXX (E.164).
 * Valid mobile prefixes: 072, 073, 078, 079 (and the fictional 070 demo range).
 */
const RW_MOBILE = /^7[02389]\d{7}$/;

export function normalizeRwandaPhone(input: string): string | null {
  const digits = input.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  let local: string;
  if (digits.startsWith('250')) local = digits.slice(3);
  else if (digits.startsWith('0')) local = digits.slice(1);
  else local = digits;
  return RW_MOBILE.test(local) ? `+250${local}` : null;
}

/** Rwandan motorcycle plates look like "RC 123 A" / "RD123B". Stored as "RC 123 A". */
export function normalizePlate(input: string): string | null {
  const m = input.toUpperCase().replace(/\s+/g, '').match(/^(R[A-Z])(\d{3})([A-Z])$/);
  return m ? `${m[1]} ${m[2]} ${m[3]}` : null;
}

/** Hide most of a phone number: +250788123456 -> +250 78* *** 456 */
export function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  return `${phone.slice(0, 4)} ${phone.slice(4, 6)}* *** ${phone.slice(-3)}`;
}
