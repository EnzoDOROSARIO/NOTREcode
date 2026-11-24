import { assert, describe, it } from '@effect/vitest'
import { type Duration, Effect, Fiber, PubSub, Ref } from 'effect'
import { pluginsHistory } from '../src/index.ts'
import { born, greet } from './fixtures.ts'
import { expectTag, platform, untilOutcome, workspace } from './workspace.ts'

const takeWithin = <A>(subscription: PubSub.Subscription<A>, millis: Duration.Input) => Effect.timeoutOption(PubSub.take(subscription), millis)

describe.concurrent('source trust', () => {
  it.live('an untrusted source is not read; trusting it loads and watches it, revoking drops it again', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      yield* ws.write('project', 'born.plugin.ts', { id: 'born', born: true })
      const trusted = yield* Ref.make(false)
      const onlyProject = (source: { readonly name: string }) => (source.name === 'project' ? Ref.get(trusted) : Effect.succeed(true))
      const { kernel, host } = yield* ws.boot({ sourceTrust: onlyProject })
      const outcomes = yield* host.subscribe
      const watcher = yield* Effect.forkChild(host.watch)

      const first = yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual(first.imported, ['installation/greeter.plugin.ts'])
      assert.deepStrictEqual(
        (yield* host.sources).map(source => source.name),
        ['installation'],
        'an untrusted source is not served',
      )
      assert.deepStrictEqual(Object.keys((yield* kernel.invoke(pluginsHistory, {}))[0]?.files ?? {}), ['installation/greeter.plugin.ts'])
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'hi ada')
      assert.strictEqual(yield* kernel.invoke(born, {}), 0, 'the project plugin never loaded; the base implementation serves')

      yield* Ref.set(trusted, true)
      assert.deepStrictEqual((yield* expectTag(yield* host.refreshSources, 'Reloaded')).changes.added, ['born'])
      const token = yield* kernel.invoke(born, {})
      assert.notStrictEqual(token, 0)
      assert.deepStrictEqual(
        (yield* host.sources).map(source => source.name),
        ['installation', 'project'],
      )
      // The watcher arm for the newly trusted source is live: an edit reloads without calling `refreshSources` again.
      yield* expectTag(yield* untilOutcome(ws.write('project', 'born.plugin.ts', { id: 'born', born: true, around: true }), outcomes), 'Reloaded')

      yield* Ref.set(trusted, false)
      assert.deepStrictEqual((yield* expectTag(yield* host.refreshSources, 'Reloaded')).changes.removed, ['born'])
      assert.deepStrictEqual(
        (yield* host.sources).map(source => source.name),
        ['installation'],
      )
      assert.strictEqual(yield* kernel.invoke(born, {}), 0, 'revoking unloads the project plugin')
      // The revoked source is no longer watched: a fresh subscription sees no outcome from its edit.
      const afterRevoke = yield* host.subscribe
      yield* ws.write('project', 'born.plugin.ts', { id: 'born', born: true })
      assert.isTrue((yield* takeWithin(afterRevoke, '150 millis'))._tag === 'None', 'a revoked source stops being watched')
      yield* Fiber.interrupt(watcher)
    }).pipe(Effect.provide(platform)),
  )

  it.live('a source trust function that fails counts as untrusted, and a reload re-evaluates it', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      yield* ws.write('project', 'born.plugin.ts', { id: 'born', born: true })
      const failing = yield* Ref.make(true)
      const onlyProject = (source: { readonly name: string }) =>
        source.name !== 'project'
          ? Effect.succeed(true)
          : Effect.flatMap(Ref.get(failing), fail => (fail ? Effect.fail(new Error('trust store unreadable')) : Effect.succeed(true)))
      const { host } = yield* ws.boot({ sourceTrust: onlyProject })
      const first = yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual(first.imported, ['installation/greeter.plugin.ts'])
      yield* Ref.set(failing, false)
      assert.deepStrictEqual((yield* expectTag(yield* host.reload, 'Reloaded')).changes.added, ['born'])
    }).pipe(Effect.provide(platform)),
  )
})
