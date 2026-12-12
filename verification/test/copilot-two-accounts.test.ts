import { describe, expect, it } from '@effect/vitest'
import { CopilotAccountProof, type CopilotAccountReceipt } from '../src/copilot-account-proof.ts'

/**
 * VISION 9.13: "Copilot and Vibe promise one account each until a second real login is proven." plans/17 A5 asks the
 * same question for Copilot. A second login is only evidenced by a receipt that says, in sanitized terms, that two
 * scratch config homes each signed in, that the two authenticated identities visibly differ (the owner's own
 * attestation: notrecode never enumerates an identifier), that A still answers after B, and that a third config home
 * answers signed out. Each test below is one way such a receipt can be empty: shared identity, unknown identity, a
 * negative control that is logged in, evidence from the wrong profile, or a field nobody wrote.
 */
const complete = {
  cliVersion: 'copilot 1.0.2',
  inheritedTokensUnset: true,
  ghFallbackRuledOut: true,
  profileA: 'authenticated',
  profileB: 'authenticated',
  identitiesDiffer: 'yes',
  returnToA: 'authenticated',
  signedOutProfile: 'unauthenticated',
} as const

const receipt = (overrides: Partial<CopilotAccountReceipt> = {}) => JSON.stringify({ ...complete, ...overrides }, null, 2)

describe('the Copilot two-account receipt', () => {
  it('accepts a complete receipt: two profiles, distinct identities, A still signed in after B, a signed-out control', () => {
    const verdict = CopilotAccountProof.check(receipt())
    expect(verdict.problems).toEqual([])
    expect(verdict.accepted).toBe(true)
  })

  it('refuses a receipt that says the two profiles share one authenticated identity', () => {
    const verdict = CopilotAccountProof.check(receipt({ identitiesDiffer: 'no' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('same authenticated identity')
  })

  it('refuses an identity nobody could see differ: an unknown is not a proof', () => {
    const verdict = CopilotAccountProof.check(receipt({ identitiesDiffer: 'unknown' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('could not see the two authenticated identities differ')
  })

  it('refuses a negative control that is logged in', () => {
    const verdict = CopilotAccountProof.check(receipt({ signedOutProfile: 'authenticated' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('not a negative control')
  })

  it('refuses a receipt whose profile A is not the one that was signed in', () => {
    const verdict = CopilotAccountProof.check(receipt({ profileA: 'unauthenticated' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('profile A')
  })

  it('refuses a receipt whose second profile never signed in', () => {
    const verdict = CopilotAccountProof.check(receipt({ profileB: 'unknown' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('profile B')
  })

  it('refuses a receipt where returning to A after B answered anything but signed in', () => {
    const verdict = CopilotAccountProof.check(receipt({ returnToA: 'unauthenticated' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('after B')
  })

  it('refuses a receipt with an inherited token still set, or an implicit gh login nobody ruled out', () => {
    const inherited = CopilotAccountProof.check(receipt({ inheritedTokensUnset: false }))
    expect(inherited.accepted).toBe(false)
    expect(inherited.problems.join('\n')).toContain('COPILOT_GITHUB_TOKEN')
    const gh = CopilotAccountProof.check(receipt({ ghFallbackRuledOut: false }))
    expect(gh.accepted).toBe(false)
    expect(gh.problems.join('\n')).toContain('gh auth')
  })

  it('refuses a receipt that is missing a field it needs', () => {
    const verdict = CopilotAccountProof.check(JSON.stringify({ ...complete, cliVersion: undefined }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('not the documented shape')
  })

  it('refuses a receipt that carries an authenticated identifier', () => {
    const verdict = CopilotAccountProof.check(JSON.stringify({ ...complete, authenticatedIdentity: 'octocat' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('not the documented shape')
  })

  it('refuses a receipt that names the two config homes by path', () => {
    const verdict = CopilotAccountProof.check(JSON.stringify({ ...complete, profileAPath: '/home/me/.copilot-a' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('not the documented shape')
  })

  it('refuses a receipt whose version is blank: both profiles have to name the CLI they ran', () => {
    const verdict = CopilotAccountProof.check(receipt({ cliVersion: '   ' }))
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.length).toBeGreaterThan(0)
  })

  it('refuses a receipt that is not JSON at all', () => {
    const verdict = CopilotAccountProof.check('two accounts, trust me')
    expect(verdict.accepted).toBe(false)
    expect(verdict.problems.join('\n')).toContain('not the documented shape')
  })
})
