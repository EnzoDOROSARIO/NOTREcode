import { describe, expect, it } from '@effect/vitest'
import { VibeBilling } from '../src/vibe-subscription-billing.ts'

/**
 * VISION 9.14: which Mistral bucket one consented Vibe subscription turn bills. The measurement itself is the owner's
 * (one paid turn, two billing reads); what can be proved here is the receipt — that a checker refuses to call anything
 * less than "API credit unchanged, Vibe & Studio grew, same window, same quiet account" a measurement.
 *
 * Every fixture below is synthetic on purpose: these tests hold the checker to the ways a receipt can look like evidence
 * while proving nothing (a coarse meter, a reset in the window, a concurrent spend, a rounded-to-zero move, a missing
 * bucket). No fixture is evidence for the VISION line; only the owner's live receipt is.
 */

type Bucket = { available: boolean; usedPercent: number; resetAt: string | null }

type Receipt = {
  cli: { version: string }
  alias: string
  consent: { ownerApproved: boolean; textOnly: boolean }
  turn: { ran: boolean; completed?: boolean; fresh?: boolean }
  source: { sameAccount: boolean; quiet: boolean; measuredVia: 'accounts.quota' | 'console'; deadlineSeconds: number; lagSeconds: number }
  precision: { apiCreditPercent: number; vibeStudioPercent: number }
  before: { at: string; apiCredit: Bucket; vibeStudio: Bucket }
  after: { at: string; apiCredit: Bucket; vibeStudio: Bucket }
}

const RESET = '2026-12-01T00:00:00Z'

/** What the owner records after the documented procedure, before anything is broken: a Vibe-only move, everything else
 * held. Percentages and steps are the shape of the live endpoint (`verification/bench/vibe-billing/README.md`). */
const complete = (): Receipt => ({
  cli: { version: '3.1.5' },
  alias: 'deepseek-v4-1-flash-1017',
  consent: { ownerApproved: true, textOnly: true },
  turn: { ran: true, completed: true, fresh: true },
  source: { sameAccount: true, quiet: true, measuredVia: 'accounts.quota', deadlineSeconds: 300, lagSeconds: 4 },
  precision: { apiCreditPercent: 0.000032, vibeStudioPercent: 0.000032 },
  before: {
    at: '2026-11-30T21:00:00Z',
    apiCredit: { available: true, usedPercent: 100, resetAt: RESET },
    vibeStudio: { available: true, usedPercent: 65.876002, resetAt: RESET },
  },
  after: {
    at: '2026-11-30T21:01:00Z',
    apiCredit: { available: true, usedPercent: 100, resetAt: RESET },
    vibeStudio: { available: true, usedPercent: 65.891186, resetAt: RESET },
  },
})

const receipt = (patch: (value: Receipt) => void) => {
  const value = complete()
  patch(value)
  return JSON.stringify(value, null, 2)
}

describe('the Vibe subscription billing receipt', () => {
  it('accepts a Vibe-only move: Vibe & Studio grew, API credit did not, same window and same quiet account', () => {
    const verdict = VibeBilling.proof(receipt(() => {}))
    expect(verdict.status).toBe('passed')
    expect(verdict.detail).toContain('Vibe & Studio')
    expect(verdict.hint).toBeUndefined()
  })

  it('fails when both counters grew: the turn could have billed the API credit', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.after.apiCredit.usedPercent = 100.000032
      }),
    )
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('API credit')
    expect(verdict.hint).toContain('api')
  })

  it('is inconclusive, never passing, when neither counter moved: the reads cannot see one turn', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.after.vibeStudio.usedPercent = value.before.vibeStudio.usedPercent
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.detail).toContain('rounded to zero')
    expect(verdict.hint).toContain('console')
  })

  it('is inconclusive when the API meter is coarser than the move Vibe & Studio showed', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.precision.apiCreditPercent = 0.5
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.detail).toContain('coarser')
    expect(verdict.hint).toContain('precision')
  })

  it('fails when the selected alias is not the one the measurement names', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.alias = 'mistral-medium-3'
      }),
    )
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('mistral-medium-3')
    expect(verdict.hint).toContain('deepseek-v4-1-flash-1017')
  })

  it('is inconclusive when the window reset between the two reads', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.after.vibeStudio.resetAt = '2027-01-01T00:00:00Z'
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.detail).toContain('reset')
    expect(verdict.hint).toContain('both reads')
  })

  it('is inconclusive when the reader named no reset window to compare', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.before.vibeStudio.resetAt = null
        value.after.vibeStudio.resetAt = null
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.detail).toContain('reset')
  })

  it('fails when a counter went backwards inside one window', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.after.vibeStudio.usedPercent = 60
      }),
    )
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('backwards')
  })

  it('is inconclusive when a bucket is missing from the read', () => {
    const missingVibe = VibeBilling.proof(
      receipt(value => {
        value.after.vibeStudio.available = false
      }),
    )
    expect(missingVibe.status).toBe('inconclusive')
    expect(missingVibe.detail).toContain('Vibe & Studio')

    const missingApi = VibeBilling.proof(
      receipt(value => {
        value.before.apiCredit.available = false
      }),
    )
    expect(missingApi.status).toBe('inconclusive')
    expect(missingApi.detail).toContain('API credit')
    expect(missingApi.hint).toContain('console')
  })

  it('is inconclusive when the second read came after the declared deadline: a lagging counter is not evidence', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.source.lagSeconds = 900
        value.after.vibeStudio.usedPercent = value.before.vibeStudio.usedPercent
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.detail).toContain('deadline')
    expect(verdict.hint).toContain('300')
  })

  it('is inconclusive when another spend could explain the growth', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.source.quiet = false
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.detail).toContain('quiet')
  })

  it('fails when the two reads did not come from the same account and organization', () => {
    const verdict = VibeBilling.proof(
      receipt(value => {
        value.source.sameAccount = false
      }),
    )
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('same account')
  })

  it('fails when the turn ran without the owner approving the spend, or was not text-only', () => {
    const unconsented = VibeBilling.proof(
      receipt(value => {
        value.consent.ownerApproved = false
      }),
    )
    expect(unconsented.status).toBe('failed')
    expect(unconsented.detail).toContain('approving')

    const toolUsing = VibeBilling.proof(
      receipt(value => {
        value.consent.textOnly = false
      }),
    )
    expect(toolUsing.status).toBe('failed')
    expect(toolUsing.detail).toContain('text-only')
  })

  it('refuses a receipt that carries an account, a balance or a token instead of a delta', () => {
    const organization = VibeBilling.proof(
      receipt(value => {
        Object.assign(value.before.apiCredit, { organization: '17f336bf-e1dd-45fc-b73f-2f99b0ebfd24' })
      }),
    )
    expect(organization.status).toBe('failed')
    expect(organization.detail).toContain('identity-shaped')

    const balance = VibeBilling.proof(
      receipt(value => {
        Object.assign(value.after.vibeStudio, { balance: '168.11' })
      }),
    )
    expect(balance.status).toBe('failed')
    expect(balance.detail).toContain('identity-shaped')
  })

  it('is inconclusive on text that is not a receipt, and names the template', () => {
    const verdict = VibeBilling.proof('{"api":"100%"}')
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.hint).toContain('template')
  })

  it('is inconclusive when no turn ran or the turn never finished', () => {
    const none = VibeBilling.proof(
      receipt(value => {
        value.turn = { ran: false }
      }),
    )
    expect(none.status).toBe('inconclusive')
    expect(none.detail).toContain('no turn')

    const unfinished = VibeBilling.proof(
      receipt(value => {
        value.turn = { ran: true, completed: false, fresh: true }
      }),
    )
    expect(unfinished.status).toBe('inconclusive')
    expect(unfinished.detail).toContain('finished')

    const stale = VibeBilling.proof(
      receipt(value => {
        value.turn = { ran: true, completed: true, fresh: false }
      }),
    )
    expect(stale.status).toBe('inconclusive')
    expect(stale.detail).toContain('first read')
  })
})
