import { describe, expect, it } from 'vitest'
import { statementOpeningPaise } from './statementOpening'

describe('statementOpeningPaise', () => {
  it('is the first row balance less what that row moved (oldest first)', () => {
    expect(statementOpeningPaise([
      { date: '2026-11-01', debitPaise: 50_00, balancePaise: 9_950_00 },
      { date: '2026-11-02', creditPaise: 2_000_00, balancePaise: 11_950_00 },
    ])).toEqual({ paise: 10_000_00, date: '2026-11-01' })
  })

  it('handles a newest-first statement', () => {
    expect(statementOpeningPaise([
      { date: '2026-11-02', creditPaise: 2_000_00, balancePaise: 11_950_00 },
      { date: '2026-11-01', debitPaise: 50_00, balancePaise: 9_950_00 },
    ])).toEqual({ paise: 10_000_00, date: '2026-11-01' })
  })

  it('keeps file order within the first day', () => {
    expect(statementOpeningPaise([
      { date: '2026-11-01', debitPaise: 19_00, balancePaise: 981_00 },
      { date: '2026-11-01', debitPaise: 50_00, balancePaise: 931_00 },
      { date: '2026-11-03', creditPaise: 25_00, balancePaise: 956_00 },
    ])).toEqual({ paise: 1_000_00, date: '2026-11-01' })
  })

  it('goes negative for an overdrawn account', () => {
    expect(statementOpeningPaise([{ date: '2026-04-01', debitPaise: 100_00, balancePaise: -600_00 }])).toEqual({ paise: -500_00, date: '2026-04-01' })
  })

  it('is unknown without a balance column', () => {
    expect(statementOpeningPaise([{ date: '2026-04-01', debitPaise: 100_00, balancePaise: null }])).toBeNull()
    expect(statementOpeningPaise([])).toBeNull()
  })
})
