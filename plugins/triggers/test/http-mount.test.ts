import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { layerStaticTokens } from '@notrecode/transport'
import type { HttpMountEntry } from '@notrecode/transport/http-mount'
import { Effect } from 'effect'
import { httpMount } from '../src/http-mount.ts'

/** The prefix the server mounts for one `plugins.builtin.triggers` entry, or `undefined` when it mounts none. */
const prefixFor = (entry: HttpMountEntry | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([])
    const route = yield* httpMount({
      kernel,
      prefix: '/hooks/',
      entry,
      participant: { id: 'owner', kind: 'human' },
      authenticate: layerStaticTokens(new Map()),
      resolveSecret: () => Effect.succeed(undefined),
    })

    return route?.prefix
  }).pipe(Effect.scoped)

/** The webhook route comes from the triggers plugin's own settings, not from a runtime that reads them by id. */
describe('the triggers webhook mount', () => {
  it.effect('serves the manifest prefix by default and the configured path when one is set', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* prefixFor(undefined), '/hooks/', 'no settings: the manifest prefix')
      assert.strictEqual(yield* prefixFor({ config: { webhooks: { enabled: true, path: '/in/' } } }), '/in/', 'webhooks.path moves it')
    }),
  )

  it.effect('mounts nothing when the entry or its webhooks are off', () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* prefixFor({ enabled: false }), 'the plugin off')
      assert.isUndefined(yield* prefixFor({ config: { webhooks: { enabled: false } } }), 'its webhooks off')
    }),
  )
})
