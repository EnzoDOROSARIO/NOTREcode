import { describe, expect, it } from '@effect/vitest'
import { VibeTwoAccounts } from '../src/vibe-account-proof.ts'

/**
 * VISION 9.13: "Copilot and Vibe promise one account each until a second real login is proven". The proof is an owner
 * procedure (two disposable `VIBE_HOME` directories, browser sign-ins, `/whoami` in each) whose only portable artifact is
 * a receipt of versions, booleans and results. These tests hold the parser to the five ways such a receipt can look
 * complete while proving nothing: a pair with no independent identities, no OIDC witness, a same-home test, a control
 * that was signed in, and an API key standing in for a subscription.
 *
 * No fixture is a substitute for the second real login: a fixture here only shows that the parser refuses to call an
 * incomplete receipt a proof, so the promise stays as-one until the owner's own receipt passes.
 */

type Receipt = {
  version: string
  oidcForced: boolean
  mistralApiKeyPresent: boolean
  auth: 'oidc' | 'api-key' | 'unknown'
  homes: ReadonlyArray<{ alias: 'a' | 'b'; home: string; identityShown: boolean; distinctIdentity: boolean }>
  reopenedFirstAfterSecond: boolean
  control: { home: string; signedOut: boolean }
  turn: { ran: true; ownerConsent: boolean; textOnly: boolean; accounts: ReadonlyArray<'a' | 'b'> } | { ran: false }
}

/** What the owner records after the documented procedure, before anything is broken. */
const complete = (): Receipt => ({
  version: '3.1.5',
  oidcForced: true,
  mistralApiKeyPresent: false,
  auth: 'oidc',
  homes: [
    { alias: 'a', home: '/tmp/vibe-two/a', identityShown: true, distinctIdentity: true },
    { alias: 'b', home: '/tmp/vibe-two/b', identityShown: true, distinctIdentity: true },
  ],
  reopenedFirstAfterSecond: true,
  control: { home: '/tmp/vibe-two/c', signedOut: true },
  turn: { ran: false },
})

const receipt = (patch: (value: Receipt) => void) => {
  const value = complete()
  patch(value)
  return JSON.stringify(value, null, 2)
}

describe('the two Vibe accounts receipt', () => {
  it('accepts a complete receipt: two OIDC homes with different identities, and a signed-out control', () => {
    const verdict = VibeTwoAccounts.proof(receipt(() => {}))
    expect(verdict.status).toBe('passed')
    expect(verdict.detail).toContain('3.1.5')
    expect(verdict.hint).toBeUndefined()
  })

  it('rejects a pair whose two displays showed the same identity: one subscription, not two', () => {
    const verdict = VibeTwoAccounts.proof(
      receipt(value => {
        value.homes[0]!.distinctIdentity = false
      }),
    )
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('same identity')
    expect(verdict.hint).toContain('as-one')
  })

  it('is inconclusive, never passing, when a home has no official identity display', () => {
    const verdict = VibeTwoAccounts.proof(
      receipt(value => {
        value.homes[1]!.identityShown = false
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.detail).toContain('b')
    expect(verdict.hint).toContain('/whoami')
  })

  it('rejects a same-home test, including one home nested inside the other', () => {
    const same = VibeTwoAccounts.proof(
      receipt(value => {
        value.homes[1]!.home = value.homes[0]!.home
      }),
    )
    expect(same.status).toBe('failed')
    expect(same.detail).toContain('same home')
    const nested = VibeTwoAccounts.proof(
      receipt(value => {
        value.homes[1]!.home = `${value.homes[0]!.home}/b`
      }),
    )
    expect(nested.status).toBe('failed')
  })

  it('rejects a negative control that was signed in, or that reuses a signed-in home', () => {
    const signedIn = VibeTwoAccounts.proof(
      receipt(value => {
        value.control.signedOut = false
      }),
    )
    expect(signedIn.status).toBe('failed')
    expect(signedIn.detail).toContain('control')
    const reused = VibeTwoAccounts.proof(
      receipt(value => {
        value.control.home = value.homes[0]!.home
      }),
    )
    expect(reused.status).toBe('failed')
  })

  it('rejects an API key standing in for a subscription sign-in', () => {
    const answered = VibeTwoAccounts.proof(
      receipt(value => {
        value.auth = 'api-key'
      }),
    )
    expect(answered.status).toBe('failed')
    expect(answered.detail).toContain('API key')
    const present = VibeTwoAccounts.proof(
      receipt(value => {
        value.mistralApiKeyPresent = true
      }),
    )
    expect(present.status).toBe('failed')
    expect(present.hint).toContain('MISTRAL_API_KEY')
  })

  it('rejects a receipt that records an identity instead of the boolean it proved', () => {
    const smuggled = JSON.stringify({ ...complete(), note: 'signed in as someone@example.com' })
    const verdict = VibeTwoAccounts.proof(smuggled)
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('identity-shaped')
    expect(VibeTwoAccounts.proof(JSON.stringify({ ...complete(), token: 'Bearer eyJhbGciOiJIUzI1NiJ9' })).status).toBe('failed')
  })

  it('needs the first home re-opened after the second sign-in, so isolation is proved and not assumed', () => {
    const verdict = VibeTwoAccounts.proof(
      receipt(value => {
        value.reopenedFirstAfterSecond = false
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.hint).toContain('Re-open')
  })

  it('rejects a live turn that ran without the owner separate consent, or was not text only', () => {
    const noConsent = VibeTwoAccounts.proof(
      receipt(value => {
        value.turn = { ran: true, ownerConsent: false, textOnly: true, accounts: ['a', 'b'] }
      }),
    )
    expect(noConsent.status).toBe('failed')
    expect(noConsent.detail).toContain('consent')
    const notText = VibeTwoAccounts.proof(
      receipt(value => {
        value.turn = { ran: true, ownerConsent: true, textOnly: false, accounts: ['a', 'b'] }
      }),
    )
    expect(notText.status).toBe('failed')
    const oneAccount = VibeTwoAccounts.proof(
      receipt(value => {
        value.turn = { ran: true, ownerConsent: true, textOnly: true, accounts: ['a'] }
      }),
    )
    expect(oneAccount.status).toBe('failed')
    const consented = VibeTwoAccounts.proof(
      receipt(value => {
        value.turn = { ran: true, ownerConsent: true, textOnly: true, accounts: ['a', 'b'] }
      }),
    )
    expect(consented.status).toBe('passed')
  })

  it('is inconclusive for the template and for anything that is not a receipt', () => {
    const template = VibeTwoAccounts.proof(VibeTwoAccounts.receiptTemplate)
    expect(template.status).toBe('inconclusive')
    expect(VibeTwoAccounts.proof('a log line that says "two accounts"').status).toBe('inconclusive')
    expect(VibeTwoAccounts.proof('{"version":"3.1.5"}').status).toBe('inconclusive')
  })

  it('treats an unforced OIDC witness as inconclusive', () => {
    const verdict = VibeTwoAccounts.proof(
      receipt(value => {
        value.oidcForced = false
      }),
    )
    expect(verdict.status).toBe('inconclusive')
    expect(verdict.hint).toContain('VIBE_CLI_OIDC_ENABLED')
  })

  it('is inconclusive when only one home is recorded, and when the aliases do not name two steps', () => {
    expect(
      VibeTwoAccounts.proof(
        receipt(value => {
          value.homes = [{ alias: 'a', home: '/tmp/vibe-two/a', identityShown: true, distinctIdentity: true }]
        }),
      ).status,
    ).toBe('inconclusive')
    expect(
      VibeTwoAccounts.proof(
        receipt(value => {
          value.homes[1]!.alias = 'a'
        }),
      ).status,
    ).toBe('inconclusive')
  })
})
