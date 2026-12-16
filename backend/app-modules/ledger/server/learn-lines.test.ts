import { describe, expect, it } from 'vitest';
import { learnFromLines } from '../ui/auditos-export';

const line = (id: string, day: string, direction: 'in' | 'out', amountPaise: number, narration: string) => ({ id, shortId: id, source: 'statement', txnAt: `2026-${day}T06:00:00Z`, direction, amountPaise, narration, partyName: null }) as never;
describe('what bank lines say about each other', () => {
  const pay = (ref: string, why: string) => `NEFT DR-SBIN0001111-MOHAN DAS-NETBANK, MUM-HDFCH0${ref}-${why}`;
  it('the same payee and amount, explained twice before', () => {
    const l = [line('a', '04-02', 'out', 500, pay('111111', 'SHOP RENT')), line('b', '05-02', 'out', 500, pay('222222', 'SHOP RENT')), line('c', '06-02', 'out', 500, pay('333333', 'BB54N179375918484')), line('d', '06-03', 'out', 900, pay('444444', 'BB54N179375918485'))];
    const got = learnFromLines(l);
    expect(got.get('c')?.name).toBe('Rent');
    expect(got.has('d')).toBe(false); // another amount: asked, not guessed
    expect(learnFromLines(l.slice(1)).has('c')).toBe(false); // once is not enough
  });
  it('a supplier paid for bills, and a cheque that came back', () => {
    const got = learnFromLines([
      line('s', '04-02', 'out', 700, 'NEFT DR-ICIC0005030-LOTUS YARNS LLP-NETBANK, MUM-HDFCH0555555-BILL PAYMENT'), line('t', '04-09', 'out', 800, 'RTGS DR-YESB0000007-LOTUS YARNS LL-NETBANK, MUM-HDFCR0666666-BB54N1'),
      line('q', '04-10', 'in', 300, 'CHQ DEP - CTS CLG1 - SERVICE BRANCH: VASAN MILLS :CANARA BANK'), line('r', '04-11', 'out', 300, 'CHQ DEP RET- FUNDS INSUFFICIENT'),
    ], 'Nila Garments', [{ name: 'Vasan Mills', side: 'customer' }]);
    expect(got.get('t')).toEqual({ name: 'LOTUS YARNS LLP', under: 'Sundry Creditors' });
    expect(got.get('r')).toEqual({ name: 'Vasan Mills', under: 'Sundry Debtors' });
  });
});
