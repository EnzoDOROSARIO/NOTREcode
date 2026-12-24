import { Query, Renderer } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { Connection, KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { WorkstreamFailure, workstreamAsksGet } from '../src/contracts.ts'
import { Resolve } from '../src/ui/ask-chip.ts'

/**
 * A chip is drawn again whenever its message comes back on screen, and each time it asked the server for its ask. An
 * answer that says "no such ask" was never kept: 249 of 260 lookups in an hour, each reading every work file (2026-12-24).
 */
const alice = human('alice')

/** What a command may read from the page's framework; a lookup uses none of it. */
const nowhere = { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }
const framework = Layer.mergeAll(
  Query.layer(),
  Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeedNone }),
  Layer.succeed(Html.Host, {
    focus: () => undefined,
    blur: () => undefined,
    scrollIntoView: () => undefined,
    measure: () => nowhere,
    select: () => undefined,
    requestSubmit: () => false,
    showPicker: () => false,
  }),
)

/** One page's connection to a server where no id is an ask; `asked` holds each id the server was asked for. */
const page = (failure: WorkstreamFailure) =>
  Effect.gen(function* () {
    const asked: Array<string> = []
    const kernel = yield* makeKernel([
      definePlugin({
        id: 'asks',
        version: '1.0.0',
        operations: [workstreamAsksGet],
        setup: Effect.succeed([
          contribute(workstreamAsksGet).impl({
            name: 'none',
            run: input =>
              Effect.suspend(() => {
                asked.push(input.id)

                return Effect.fail(failure)
              }),
          }),
        ]),
      }),
    ])
    const client = KernelClient.of({
      participant: alice.participant,
      invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
      invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
      stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, alice)),
      generations: Stream.empty,
      status: Stream.empty,
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })
    // Each chip is an island with its own copy of the page's client, as the shell hands them out.
    const drawChip = (askId: string) =>
      Resolve.use(resolve => resolve({ askId })).pipe(
        Effect.provide(Resolve.layer, { local: true }),
        Effect.provideService(KernelClient, Connection.derived({ base: client, derived: { ...client } })),
      )

    return { asked, drawChip }
  })

describe('an id no ask answers, drawn again on one page', () => {
  it.effect('is asked for once, and again after ten minutes: the ask may have been written since', () =>
    Effect.gen(function* () {
      const { asked, drawChip } = yield* page(new WorkstreamFailure({ message: 'no ask', hint: 'capture it', reason: 'no-ask' }))
      for (const askId of ['zzzz1000', 'zzzz1000', 'zzzz2000', 'zzzz1000']) assert.strictEqual((yield* drawChip(askId))._tag, 'Missing')
      assert.deepStrictEqual(asked, ['zzzz1000', 'zzzz2000'])

      yield* TestClock.adjust('10 minutes')
      yield* drawChip('zzzz1000')
      assert.deepStrictEqual(asked, ['zzzz1000', 'zzzz2000', 'zzzz1000'])
    }).pipe(Effect.scoped, Effect.provide(framework)),
  )

  it.effect('is asked for again when the read itself failed: nobody said there is no such ask', () =>
    Effect.gen(function* () {
      const { asked, drawChip } = yield* page(new WorkstreamFailure({ message: 'the work files could not be read', hint: 'retry' }))
      yield* drawChip('zzzz1000')
      yield* drawChip('zzzz1000')
      assert.deepStrictEqual(asked, ['zzzz1000', 'zzzz1000'])
    }).pipe(Effect.scoped, Effect.provide(framework)),
  )
})
