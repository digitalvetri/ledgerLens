import { describe, expect, it } from 'vitest';
import { formatInr, paiseToRupeesNumber, parseInrToPaise } from './money';

describe('parseInrToPaise', () => {
  const cases: [string, number | null][] = [
    ['₹1,23,456.50', 12345650],
    ['₹ 1,23,456.50', 12345650],
    ['1,250.00', 125000],
    ['1,250', 125000],
    ['₹3,200', 320000],
    ['Rs 500', 50000],
    ['Rs. 500.5', 50050],
    ['Rs.1250', 125000],
    ['INR 12,500.00', 1250000],
    ['12500', 1250000],
    ['0.01', 1],
    ['0.5', 50],
    ['1,234,567.89', 123456789],
    ['12,34,56,789.00', 12345678900],
    ['₹850', 85000],
    ['850/-', 85000],
    ['Rs. 850/-', 85000],
    ['  ₹ 99  ', 9900],
    ['₹10,00,000', 100000000],
    ['-₹500', -50000],
    ['- 500', -50000],
    ['+500', 50000],
    ['₹ 1,000.00', 100000],
    ['500 rupees', 50000],
    ['0', 0],
    ['', null],
    ['abc', null],
    ['1,2,3', null],
    ['12,34', null],
    ['1.234', null],
    ['100 200', null],
    ['₹', null],
    ['1,23,4567', null],
  ];
  it.each(cases)('%s → %s', (input, expected) => expect(parseInrToPaise(input)).toBe(expected));
  it('handles null/undefined', () => {
    expect(parseInrToPaise(null)).toBeNull();
    expect(parseInrToPaise(undefined)).toBeNull();
  });
  it('never produces float artefacts', () => expect(parseInrToPaise('0.29')).toBe(29));
});

describe('formatInr', () => {
  it('formats Indian grouping', () => expect(formatInr(12345650)).toBe('₹1,23,456.50'));
  it('formats small', () => expect(formatInr(5)).toBe('₹0.05'));
  it('formats negative', () => expect(formatInr(-320000)).toBe('-₹3,200.00'));
  it('paiseToRupeesNumber', () => expect(paiseToRupeesNumber(12345650)).toBe(123456.5));
});
