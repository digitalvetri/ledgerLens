import { describe, expect, it } from 'vitest';
import { partiesNamed } from './accountingRules';

describe('the customer a bank line names, from any bank', () => {
  const parties = ['Vasan Mills', 'Vasan Mills Branch-1', 'Bluebell', 'Anbu Textiles and Silks', 'Sri Pooja Yarns'].map((name) => ({ name, side: 'customer' as const }));
  it.each([
    ['CHQ DEP - CTS CLG1 - SERVICE BRANCH: VASAN MILLS :CANARA BANK', 'Vasan Mills'],
    ['CHQ DEP - CTS CLG1 - SERVICE BRANCH: BLUEBELL :FEDERAL BANK LTD', 'Bluebell'],
    ['NEFT CR-KVBL0002101-ANBUTEXTILESANDSILKS-NILA GARMENTS-KVBLH00271922848', 'Anbu Textiles and Silks'],
    ['UPI/CR/669063389865/SRI POOJA YARNS/SBIN', 'Sri Pooja Yarns'],
    ['FT-XX8533-SSM PDM-BLUEBELL-F63322248791', 'Bluebell'],
  ])('%s', (narration, want) => {
    expect(partiesNamed(parties, { id: 'x', source: 'statement', direction: 'in', partyName: null, narration } as never, false).map((p) => p.name)).toEqual([want]);
  });
});
