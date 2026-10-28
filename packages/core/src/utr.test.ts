import { describe, expect, it } from 'vitest';
import { extractUtrFromNarration, formatUtr, isValidUtr, normalizeUtr } from './utr';

describe('utr', () => {
  it('normalizes and validates', () => {
    expect(normalizeUtr('3301 1234 5678')).toBe('330112345678');
    expect(normalizeUtr('3301-1234-5678')).toBe('330112345678');
    expect(normalizeUtr('  ')).toBeNull();
    expect(isValidUtr('330112345678')).toBe(true);
    expect(isValidUtr('33011234567')).toBe(false);
    expect(isValidUtr('33011234567A')).toBe(false);
    expect(formatUtr('330112345678')).toBe('3301 1234 5678');
  });

  const banks: [string, string, string | null][] = [
    ['HDFC', 'UPI-KUMAR YARNS-kumaryarns@okicici-ICIC0001234-330198765432-INV 2231', '330198765432'],
    ['SBI', 'TO TRANSFER-UPI/DR/330198765432/KUMAR YARNS/ICIC/kumaryarns@okicici/Payment--', '330198765432'],
    ['SBI cr', 'BY TRANSFER-UPI/CR/330112345678/SRI RAM/UTIB/sriram@okaxis/Inv--', '330112345678'],
    ['ICICI', 'UPI/330198765432/Inv 2231/kumaryarns@okicici/ICICI Bank', '330198765432'],
    ['Axis', 'UPI/P2A/330198765432/KUMAR YARNS/ICICI Bank', '330198765432'],
    ['Axis P2M', 'UPI/P2M/330112345678/SRI RAM TRADERS/Axis Bank', '330112345678'],
    ['Kotak', 'UPI/KUMAR YARNS/330198765432/Inv 2231', '330198765432'],
    ['BoB', 'UPI:330198765432:kumaryarns@okicici', '330198765432'],
    ['IMPS (not UPI)', 'IMPS-330212345678-ANAND-XXXXXXX1234', null],
    ['IMPS axis', 'IMPS/P2A/330312345678/ANAND/HDFC', null],
    ['NEFT', 'NEFT CR-HDFC0000001-ACME PVT LTD-N301262345678901', null],
    ['NEFT icici', 'NEFT-ICIN331023456789-RENT OCT', null],
    ['cheque', 'BY CLEARING-CHQ 004512', null],
    ['UPI without utr', 'UPI-REVERSAL-XXXX1234', null],
    ['13 digits', 'UPI/3301987654321/foo', null],
  ];
  it.each(banks)('%s', (_bank, narration, utr) => expect(extractUtrFromNarration(narration)).toBe(utr));
  it('null-safe', () => expect(extractUtrFromNarration(null)).toBeNull());
});
