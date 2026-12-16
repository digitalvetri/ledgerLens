import { expect, it } from 'vitest';
import { maskRawMessage, passwordCandidates as p, statedPasswords } from './file-password';

it('reads the password a caption gives', () => {
  expect(p('password 90817263')[0]).toBe('90817263');
  expect(p('Nov statement, Password is: RAVI0101.')).toContain('RAVI0101');
  expect(p('bank statement pw-Ravi@12')[0]).toBe('Ravi@12');
  expect(p('password for this pdf ravi0101')).toContain('RAVI0101');
  expect(p('4455 is the password')).toContain('4455');
  expect(p('90817263')).toEqual(['90817263']);
  expect(p('password RAVI 0101')).toContain('RAVI0101');
});
it('a caption without one gives nothing to try', () => {
  expect(p('bank statement')).toEqual([]);
  expect(p(null)).toEqual([]);
});

const first = (t: string) => statedPasswords(t).passwords.map((x) => x[0]);
it.each([
  ['password RAVI1234', 'RAVI1234', 'password ••••'],
  ['Password: ravikumar', 'ravikumar', 'Password: ••••'],
  ['PASSWORD - 90817263', '90817263', 'PASSWORD - ••••'],
  ['Nov statement, Password is RAVI0101.', 'RAVI0101.', 'Nov statement, Password is ••••'],
  ['statement password\nRavi@12', 'Ravi@12', 'statement password\n••••'],
  ['password for this pdf ravi0101', 'ravi0101', 'password for this pdf ••••'],
  ['password for all hdfc bank statements: ravi0101', 'ravi0101', 'password for all hdfc bank statements: ••••'],
  ['pwd=abcd', 'abcd', 'pwd=••••'],
  ['passward 4455', '4455', 'passward ••••'],
  ['password RAVI 0101', 'RAVI0101', 'password ••••'],
  ['4455 is the password', '4455', '•••• is the password'],
  ['password 4455 paid 5000 to Ravi', '4455', 'password •••• paid 5000 to Ravi'],
])('%s: kept, and hidden in the message', (text, value, masked) => {
  expect(first(text)).toEqual([value]);
  expect(statedPasswords(text).masked).toBe(masked);
});
it('a full stop after it is tried both ways; two in one message are two', () => {
  expect(statedPasswords('Password is RAVI0101.').passwords[0]).toContain('RAVI0101');
  expect(first('HDFC password 1234, SBI password 5678')).toEqual(['1234,', '5678']);
});
it.each(['password protected file', 'password will send later', 'Password is wrong', 'password?', 'PASSWORD NOT WORKING', 'passed bill 4500 to Kumar', 'gate pass 500', 'pin code 641001', 'paid 5000 to Ravi', 'password ••••', 'office rent 12500'])('%s: an ordinary message stays as it is', (text) => {
  expect(statedPasswords(text)).toEqual({ passwords: [], masked: text });
});
it('hides it in the WhatsApp message too, leaving what the download needs', () => {
  const raw = { key: { id: 'A' }, message: { documentMessage: { caption: 'password 4455', mediaKey: 'pw 4455==', fileLength: '10' } } };
  expect(maskRawMessage(raw)).toEqual({ key: { id: 'A' }, message: { documentMessage: { caption: 'password ••••', mediaKey: 'pw 4455==', fileLength: '10' } } });
});
