import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Redacted, Ref, type Scope } from 'effect'
import { secretServiceBackend } from '../src/secret-service.ts'

/**
 * The Linux Secret Service through the real `secret-tool`: opt-in (`MAOCODE_TEST_SECRET_TOOL=1`) and only with an
 * unlocked login keyring on a session bus (the CI step runs it under `dbus-run-session` with gnome-keyring). The service
 * is `maocode-test-<hex>`, so no item this person owns is read or written, and everything written is deleted.
 */
const optedIn = globalThis.process.env['MAOCODE_TEST_SECRET_TOOL'] === '1'
const absent =
  globalThis.process.platform === 'linux'
    ? optedIn
      ? false
      : 'the Secret Service test writes real keyring items: set MAOCODE_TEST_SECRET_TOOL=1 with an unlocked keyring to run it'
    : 'the Secret Service exists on Linux'

/** The value the round trip stores: no output, error or argv of this store may contain it. */
const value = 'sk-secret-tool-test-never-printed'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 20_000)

/**
 * A `maocode-test-<hex>` service and a `cleanup` that clears every alias the test wrote. It runs from `Effect.ensuring`,
 * because clearing spawns `secret-tool` and a scope that is closing refuses new child processes.
 */
const session = Effect.gen(function* () {
  const namespace = `maocode-test-${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
  const backend = yield* secretServiceBackend({ namespace })
  const written = yield* Ref.make<ReadonlyArray<string>>([])
  const remove = backend.remove
  const store = (alias: string, secret: string) =>
    Effect.gen(function* () {
      const set = backend.set
      if (set === undefined) return yield* Effect.die('the Secret Service backend is writable')
      yield* Ref.update(written, aliases => [...aliases, alias])
      return yield* set({ alias, value: Redacted.make(secret) })
    })
  const cleanup =
    remove === undefined
      ? Effect.void
      : Ref.get(written).pipe(Effect.flatMap(aliases => Effect.forEach(aliases, alias => Effect.ignore(remove(alias)), { concurrency: 1 })))
  return { namespace, backend, store, cleanup }
})

describe.skipIf(absent)('the Linux Secret Service backend', () => {
  live('reports a usable keyring, then stores, lists, reads and clears a value under a test-only service', () =>
    Effect.gen(function* () {
      const { namespace, backend, store, cleanup } = yield* session
      yield* Effect.gen(function* () {
        const probe = yield* backend.probe
        assert.strictEqual(probe.state, 'ready', `the keyring is unlocked on this machine: ${String(probe.next)}`)
        assert.include(probe.location, namespace)

        yield* store('MAOCODE_TEST_ALIAS', value)
        const read = yield* backend.get('MAOCODE_TEST_ALIAS')
        assert.isTrue(Option.isSome(read))
        assert.strictEqual(Option.isSome(read) ? Redacted.value(read.value) : '', value)
        assert.include(yield* backend.names, 'MAOCODE_TEST_ALIAS')

        const remove = backend.remove
        if (remove === undefined) return yield* Effect.die('the Secret Service backend is writable')
        assert.isTrue(yield* remove('MAOCODE_TEST_ALIAS'))
        assert.isTrue(Option.isNone(yield* backend.get('MAOCODE_TEST_ALIAS')))
        assert.notInclude(yield* backend.names, 'MAOCODE_TEST_ALIAS')
        // Clearing an absent item is not an error: it says it removed nothing.
        assert.isFalse(yield* remove('MAOCODE_TEST_ALIAS'))
      }).pipe(Effect.ensuring(cleanup))
    }),
  )
})
