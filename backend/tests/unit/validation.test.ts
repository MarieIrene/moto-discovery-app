import { maskPhone, normalizePlate, normalizeRwandaPhone } from '../../src/lib/phone';
import { registerSchema, identifierField } from '../../src/modules/auth/auth.schemas';

describe('Rwandan phone numbers', () => {
  it.each([
    ['0788123456', '+250788123456'],
    ['788123456', '+250788123456'],
    ['+250 788 123 456', '+250788123456'],
    ['250-722-123-456', '+250722123456'],
    ['0700000101', '+250700000101'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeRwandaPhone(input)).toBe(expected);
  });

  it.each(['12345', '0612345678', '+254712345678', 'abc'])('rejects %s', (input) => {
    expect(normalizeRwandaPhone(input)).toBeNull();
  });

  it('masks a phone number', () => {
    expect(maskPhone('+250788123456')).toBe('+250 78* *** 456');
  });
});

describe('plates', () => {
  it('normalises spacing and case', () => {
    expect(normalizePlate('rc123a')).toBe('RC 123 A');
    expect(normalizePlate('RD 456 B')).toBe('RD 456 B');
  });
  it('rejects nonsense', () => {
    expect(normalizePlate('ABC')).toBeNull();
  });
});

describe('register schema', () => {
  it('requires a phone or an e-mail', () => {
    expect(registerSchema.safeParse({ fullName: 'Jean' }).success).toBe(false);
  });
  it('rejects weak passwords', () => {
    expect(registerSchema.safeParse({ fullName: 'Jean', phone: '0788123456', password: 'short' }).success).toBe(false);
  });
  it('accepts a valid passenger', () => {
    const r = registerSchema.safeParse({ fullName: 'Jean', phone: '0788123456', password: 'Secret123' });
    expect(r.success && r.data.phone).toBe('+250788123456');
  });
  it('identifier detects e-mail vs phone', () => {
    expect(identifierField.parse('Me@Example.com')).toEqual({ kind: 'email', value: 'me@example.com' });
    expect(identifierField.parse('0788123456')).toEqual({ kind: 'phone', value: '+250788123456' });
  });
});
