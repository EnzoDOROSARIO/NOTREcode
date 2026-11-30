// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Deferred, Effect, Layer, type Schema } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'

/**
 * The status-bar count of a thread's open portals (`ui/portals-status.js`) on the plugin UI API v2, mounted as the page
 * mounts it: it reads `portals.list` for the thread the shell passes, counts only the portals still open, and draws
 * nothing for a thread with none, no thread, or a caller who may not read the list. The producer's declaration is
 * asserted in `ui.test.ts`.
 */

const services = Layer.provideMerge(temporaryDatabase('portals-status-ui.db'), NodeServices.layer)

const status = { slot: 'statusbar.items', id: 'portals.status', module: 'ui/portals-status.js' }

const portal = (id: string, change: { readonly status?: string; readonly port?: number; readonly title?: string } = {}) => ({
  id,
  thread: 't1',
  owner: 'alice',
  port: change.port ?? 5173,
  process: 'dev',
  title: change.title ?? 'Web dev server',
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_028_800_000,
  closedAt: change.status === 'closed' ? 1_700_000_050_000 : null,
  status: change.status ?? 'open',
})

type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

const chipOf = (invokeById: InvokeById) => pluginSlots({ plugin: 'portals', folder: 'plugins/portals', modules: [status], fixtures: [], invokeById })

describe('the portals status item on Effect UI', () => {
  it.live('counts the thread’s open portals, leaving a closed one out', () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      const chip = yield* chipOf((operation, input) => {
        calls.push({ operation, input })
        return Effect.succeed([portal('ptl_a'), portal('ptl_b', { title: 'Storybook', port: 6006 }), portal('ptl_c', { status: 'closed' })])
      })
      const shown = yield* chip.mount(status, { threadId: 't1' })
      yield* appeared(shown, '[data-portals-status="2"] button', '2 portals')
      assert.deepStrictEqual(calls, [{ operation: 'portals.list', input: { thread: 't1' } }])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('draws nothing and asks nothing while no thread is open', () =>
    Effect.gen(function* () {
      const calls: Array<string> = []
      const chip = yield* chipOf(operation => {
        calls.push(operation)
        return Effect.succeed([portal('ptl_a')])
      })
      const shown = yield* chip.mount(status, { threadId: '' })
      yield* appeared(shown, '[data-portals-status="hidden"]')
      assert.deepStrictEqual(calls, [])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('hides for a caller who may not read the list, instead of an error in the status bar', () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>()
      const chip = yield* chipOf(() =>
        Effect.andThen(
          Deferred.succeed(asked, undefined),
          Effect.fail({ _tag: 'OperationDenied', operationId: 'portals.list', message: 'portals.list needs a grant' }),
        ),
      )
      const shown = yield* chip.mount(status, { threadId: 't1' })
      yield* Deferred.await(asked)
      yield* appeared(shown, '[data-portals-status="hidden"]')
      assert.isNull(shown.querySelector('[role="alert"]'))
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
