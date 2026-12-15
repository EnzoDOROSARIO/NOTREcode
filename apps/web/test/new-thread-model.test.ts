// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { composerSeat } from '@notrecode/web-plugin/composer-route'
import { newThreadModelKey, readNewThreadModel } from '../src/web/shell/new-thread-model.ts'

/**
 * The model this browser's new threads start on reaches a plugin through `composerSeat.newThread` (a backlog item's
 * Start agent starts from it), never through the page's storage key.
 */
describe('the new-thread model, as a plugin reads it', () => {
  it('publishes the kept pick as a composer route, and null once none is kept', () => {
    const route = { model: 'codex/gpt-6-sol', account: 'codex-work', effort: 'high' }
    globalThis.localStorage.setItem(
      newThreadModelKey,
      JSON.stringify({ id: 'codex', model: 'codex/gpt-6-sol', effort: 'high', route, accountName: 'Codex Work' }),
    )
    readNewThreadModel()
    assert.deepStrictEqual(composerSeat.newThread.current(), {
      agent: 'codex',
      model: 'codex/gpt-6-sol',
      effort: 'high',
      account: 'codex-work',
      accountName: 'Codex Work',
    })
    globalThis.localStorage.removeItem(newThreadModelKey)
    readNewThreadModel()
    assert.isNull(composerSeat.newThread.current())
  })
})
