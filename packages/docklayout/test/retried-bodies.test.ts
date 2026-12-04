import { assert, describe, it } from '@effect/vitest'
import type { IslandParams } from '@maocode/web-plugin'
import { createRegistry } from '../src/ui/body.ts'
import { LayoutMessage } from '../src/ui/model.ts'
import { makeLayoutPart } from '../src/ui/update.ts'
import { emptyDocument, registerDemoKinds } from './ui-host.ts'

/**
 * A view whose code was fetched while the connection was down keeps "could not load" until the page reloads; the host
 * says the connection is back, and every failed body asks for its code again (owner round 12, the reconnect bar).
 */
describe('retried bodies', () => {
  it('clears every failed body and loads each again', () => {
    const registry = createRegistry<IslandParams>()
    registerDemoKinds(registry)
    const part = makeLayoutPart({ registry, defaultDocument: emptyDocument })
    const started = part.layoutInit().model
    const failed = part.layoutUpdate(
      part.layoutUpdate(started, LayoutMessage.FailedBody({ key: 'notes', message: 'Disconnected' })).model,
      LayoutMessage.FailedBody({ key: 'slot:a:b', message: 'Disconnected' }),
    ).model
    assert.deepStrictEqual(Object.keys(failed.failed), ['notes', 'slot:a:b'])
    const retried = part.layoutUpdate(failed, LayoutMessage.RetriedBodies())
    assert.deepStrictEqual(retried.model.failed, {}, 'no body still says it failed')
    assert.strictEqual(retried.commands.length, 2, 'one load per failed body')
  })
})
