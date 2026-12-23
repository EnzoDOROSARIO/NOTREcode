// @vitest-environment node
import { afterAll, assert, beforeAll, describe, it, vi } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { TransportClient } from '@notrecode/transport/client'
import { Effect, Schema, Stream } from 'effect'
import { paletteTools } from '@notrecode/web-plugin/testing'

/**
 * A `Copy` page command (owner round 10, DSH's rail-foot link "Copy URL for agents"): the page calls the query and puts
 * the text its `field` names on the clipboard; an answer without that text copies nothing and says what to run.
 */

const where = defineOperation({
  id: 'fixture.where',
  kind: 'query',
  description: 'Where this server listens.',
  input: Schema.Struct({}),
  output: Schema.Struct({ server: Schema.NullOr(Schema.Struct({ url: Schema.String })) }),
})

const serving = (server: { readonly url: string } | null) =>
  definePlugin({
    id: 'fixture-where',
    version: '1.0.0',
    operations: [where],
    setup: Effect.succeed([contribute(where).impl({ name: 'fixture', strength: 'default', run: () => Effect.succeed({ server }) })]),
  })

/** The page's `KernelClient`, over a real kernel instead of a socket: the answer calls operations by id. */
const client = (kernel: KernelShape): TransportClient => ({
  participant: { id: 'local', kind: 'human' },
  invoke: (operation, input) => kernel.invoke(operation, input),
  invokeById: (operation, input) => kernel.invokeEncoded(operation, input),
  stream: (operation, input) => kernel.stream(operation, input),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

/** A clipboard stand-in for the node test environment: `copyText` reads `navigator.clipboard` on the page. */
let clipboardText = ''
beforeAll(() => {
  vi.stubGlobal('navigator', {
    clipboard: {
      readText: () => Promise.resolve(clipboardText),
      writeText: (text: string) => {
        clipboardText = text
        return Promise.resolve()
      },
    },
  })
})
// Test files share a worker: a later file must not find this clipboard.
afterAll(() => void vi.unstubAllGlobals())

describe('a Copy page command', () => {
  it.effect('puts the field the answer names on the clipboard', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([serving({ url: 'http://192.168.1.44:7340' })])
      const answer = yield* paletteTools.answer(client(kernel), { _tag: 'Operation', operation: where.id, input: {}, copy: 'server.url' })
      assert.deepStrictEqual(answer, { _tag: 'State', state: '' })
      assert.strictEqual(yield* Effect.promise(() => navigator.clipboard.readText()), 'http://192.168.1.44:7340')
    }),
  )

  it.effect('an answer without that text copies nothing and names the command that shows why', () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => navigator.clipboard.writeText('kept'))
      const kernel = yield* makeKernel([serving(null)])
      const answer = yield* paletteTools.answer(client(kernel), { _tag: 'Operation', operation: where.id, input: {}, copy: 'server.url' })
      assert.deepStrictEqual(answer, { _tag: 'Failed', message: 'fixture.where answered no server.url to copy: run `notre fixture where` to see why.' })
      assert.strictEqual(yield* Effect.promise(() => navigator.clipboard.readText()), 'kept')
    }),
  )
})
