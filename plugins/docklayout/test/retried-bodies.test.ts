import { assert, describe, it } from '@effect/vitest'
import type { IslandParams } from '@notrecode/web-plugin'
import { Effect, Layer } from 'effect'
import { createRegistry } from '../src/ui/body.ts'
import { LayoutMessage } from '../src/ui/model.ts'
import { layoutCommands, makeLayoutPart } from '../src/ui/update.ts'
import { emptyDocument, labelBody, memoryStore, registerDemoKinds } from './ui-host.ts'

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

/**
 * A page opened before `notre serve` restarted on a new build fails its next lazy view: the host's `recoverLoad` checks
 * the served build first, so a dropped chunk is loaded again, and a replaced build keeps the view loading while the page
 * reloads onto it, instead of "This view could not load … Reload the page".
 */
describe('a body that failed to load asks the host first', () => {
  const failingOnce = () => {
    const registry = createRegistry<IslandParams>()
    let calls = 0
    registry.registerKind({
      id: 'flaky',
      title: 'Flaky',
      body: () => {
        calls += 1
        return calls === 1 ? Promise.reject(new TypeError('Failed to fetch dynamically imported module')) : Promise.resolve(labelBody('flaky'))
      },
    })
    return { registry, calls: () => calls }
  }
  const loadCommand = (part: ReturnType<typeof makeLayoutPart<IslandParams>>) => {
    const failed = part.layoutUpdate(part.layoutInit().model, LayoutMessage.FailedBody({ key: 'flaky', message: 'Disconnected' })).model
    const [command] = part.layoutUpdate(failed, LayoutMessage.RetriedBodies()).commands
    if (command?._tag !== 'Effect') throw new Error('RetriedBodies asked for no load')
    return command.effect.pipe(Effect.provide(layoutCommands.pipe(Layer.provide(memoryStore))))
  }

  it.effect('says why it failed when there is no host to ask', () =>
    Effect.gen(function* () {
      const { registry, calls } = failingOnce()
      const part = makeLayoutPart({ registry, defaultDocument: emptyDocument })
      const message = 'TypeError: Failed to fetch dynamically imported module'
      assert.deepStrictEqual(yield* loadCommand(part), LayoutMessage.FailedBody({ key: 'flaky', message }))
      assert.strictEqual(calls(), 1)
    }),
  )

  it.effect('loads it once more when the build is the page’s own', () =>
    Effect.gen(function* () {
      const { registry, calls } = failingOnce()
      const part = makeLayoutPart({ registry, defaultDocument: emptyDocument, recoverLoad: load => Effect.tryPromise(load) })
      assert.deepStrictEqual(yield* loadCommand(part), LayoutMessage.LoadedBody({ key: 'flaky' }))
      assert.strictEqual(calls(), 2)
    }),
  )

  // Live clock: the 50 ms bound is what shows the load never answers.
  it.live('keeps loading while the page reloads onto a new build', () =>
    Effect.gen(function* () {
      const { registry } = failingOnce()
      const part = makeLayoutPart({ registry, defaultDocument: emptyDocument, recoverLoad: () => Effect.never })
      const answer = yield* loadCommand(part).pipe(Effect.timeoutOption('50 millis'))
      assert.isTrue(answer._tag === 'None', 'no failure is said while the page reloads')
    }),
  )
})
