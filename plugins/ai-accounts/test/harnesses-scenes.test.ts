import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { accountsDetect, accountsList } from '../src/contracts.ts'
import { harnessFleetPlan, harnessUpdatePlan } from '../src/harness.ts'
import scenes from '../ui/scenes.ts'

/**
 * Settings › Harnesses' scenes (`plugins/ai-accounts/ui/scenes.ts`): every entry state plus the refusal on a phone, and
 * fixtures that decode through the operations' own output Schemas, so a capture never draws a shape the server never sends.
 */

const fixtureOf = (scene: string, operation: string) => {
  const found = scenes.scenes.find(each => each.id === scene)?.fixtures.find(each => each.operation === operation)
  assert.isDefined(found, `${operation} is answered in scene ${scene}`)
  return found.reply
}

describe('Harnesses scenes', () => {
  it('declares the entry states plus the refusal on a phone, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(scene => `${scene.id} ${scene.state} ${scene.viewport}`),
      [
        'ai-accounts-empty-harnesses empty desktop',
        'ai-accounts-loading-harnesses loading desktop',
        'ai-accounts-error-harnesses error desktop',
        'ai-accounts-populated-harnesses populated desktop',
        'ai-accounts-populated-status populated desktop',
        'ai-accounts-phone-status phone phone',
        'ai-accounts-empty-accounts empty desktop',
        'ai-accounts-loading-accounts loading desktop',
        'ai-accounts-error-accounts error desktop',
        'ai-accounts-populated-accounts populated desktop',
        'ai-accounts-phone-accounts phone phone',
        'ai-accounts-phone-harnesses phone phone',
      ],
    )
  })

  it('the status scenes answer accounts.list with three signed-in accounts whose quota is known, so the bar draws each chip', () => {
    for (const scene of ['ai-accounts-populated-status', 'ai-accounts-phone-status']) {
      const reply = fixtureOf(scene, 'accounts.list')
      assert.isTrue(reply.ok)
      if (!reply.ok) return
      const views = Schema.decodeUnknownSync(accountsList.output)(reply.output)
      assert.deepStrictEqual(
        views.map(view => [view.account.displayName, view.quota?.state]),
        [
          ['Claude Work', 'known'],
          ['Codex Pat', 'known'],
          ['Codex Team', 'known'],
        ],
      )
    }
  })

  it('the populated scene answers with a plan and a fleet the operations decode, one row per state', () => {
    const plan = fixtureOf('ai-accounts-populated-harnesses', 'harness.updatePlan')
    const fleet = fixtureOf('ai-accounts-populated-harnesses', 'harness.fleetPlan')
    assert.isTrue(plan.ok && fleet.ok)
    if (!plan.ok || !fleet.ok) return
    const decoded = Schema.decodeUnknownSync(harnessUpdatePlan.output)(plan.output)
    assert.deepStrictEqual(
      decoded.targets.map(target => target.state),
      ['ready', 'current', 'manual', 'missing'],
    )
    assert.strictEqual(Schema.decodeUnknownSync(harnessFleetPlan.output)(fleet.output).machines.length, 1)
  })

  it('the refused scenes fail the read with the owner’s command in backticks, as the server words it', () => {
    for (const scene of ['ai-accounts-error-harnesses', 'ai-accounts-phone-harnesses']) {
      const reply = fixtureOf(scene, 'harness.updatePlan')
      assert.isFalse(reply.ok)
      if (!reply.ok) assert.include(reply.error, '`notre harness grant --recipient web-dev --yes`')
    }
  })

  it('the Accounts scenes answer accounts.detect with a Detection the operation decodes: one login to add beside the account', () => {
    const detection = fixtureOf('ai-accounts-populated-accounts', 'accounts.detect')
    const listed = fixtureOf('ai-accounts-populated-accounts', 'accounts.list')
    assert.isTrue(detection.ok && listed.ok)
    if (!detection.ok || !listed.ok) return
    const decoded = Schema.decodeUnknownSync(accountsDetect.output)(detection.output)
    assert.deepStrictEqual([decoded.pending, decoded.settled], [1, false])
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(accountsList.output)(listed.output).map(view => view.account.displayName),
      ['Claude Work'],
    )
  })
})
