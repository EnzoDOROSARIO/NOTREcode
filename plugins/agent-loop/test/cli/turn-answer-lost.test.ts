import { assert, describe, it } from '@effect/vitest'
import { failure } from '@notrecode/cli-plugin'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { runsPlugin } from '@notrecode/runs'
import { runsList, runsWatch } from '@notrecode/runs/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { type ReplCalls, turns } from '../../src/cli/turn.ts'
import { agentLoopPlugin, agentRun, turnRunKind } from '../../src/index.ts'

const model = 'scripted/default'

const refused = (error: unknown) => failure(Schema.is(Schema.Struct({ _tag: Schema.String }))(error) ? error._tag : String(error), 'test')

/**
 * The connection a terminal on the background server holds: the server ran the operation, the connection dropped before
 * its answer arrived, and the terminal sends the same call again on the next one (`thin-repl-attach.ts` `withClient`).
 * `settled` runs between the two sends.
 */
const losing = (kernel: KernelShape, lost: string, settled: Effect.Effect<void>): ReplCalls => ({
  invoke: (operation, input) => {
    const sent = kernel.invoke(operation, input).pipe(Effect.mapError(refused))
    return operation.id === lost ? sent.pipe(Effect.andThen(settled), Effect.andThen(sent)) : sent
  },
  stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.mapError(refused)),
  invokeEncoded: () => Effect.die('a turn makes no encoded calls'),
  streamEncoded: () => Stream.die('a turn makes no encoded calls'),
})

/** Types one message while the answer to `lost` never arrives, and reads the thread back. */
const typed = (lost: string) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernelWithBus([
      threadsPlugin,
      runsPlugin(),
      modelsPlugin(),
      scriptedModels({ turns: [{ text: ['the answer'] }, { text: ['a second answer'] }] }),
      agentLoopPlugin({ defaultModel: model, agents: [{ id: 'default', tools: [] }] }),
    ])
    const thread = yield* kernel.invoke(threadsCreate, { title: 'A dropped connection' })
    const turnEnded = kernel.stream(runsWatch, { threadId: thread.id }).pipe(
      Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
      Stream.runHead,
      Effect.orDie,
      Effect.asVoid,
    )
    const outcome = yield* turns.run({
      kernel: losing(kernel, lost, lost === agentRun.id ? turnEnded : Effect.void),
      threadId: thread.id,
      start: { _tag: 'message', parts: [{ _tag: 'Text', text: 'one more' }] },
      agent: undefined,
      model: undefined,
      decide: () => Effect.succeed('approve'),
      emit: () => Effect.void,
    })
    const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 50 })
    const said = page.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
    const runs = yield* kernel.invoke(runsList, { threadId: thread.id, kind: turnRunKind })

    return { state: outcome.run.state, said, runs: runs.length }
  }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' })))

describe('a typed message whose answer is lost with the connection', () => {
  it.live('is followed to its answer when its turn ended before the call was sent again, never refused', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* typed(agentRun.id), { state: 'completed', said: ['one more', 'the answer'], runs: 1 })
    }),
  )

  it.live('is posted once when posting it is sent again', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* typed(messagesSend.id), { state: 'completed', said: ['one more', 'the answer'], runs: 1 })
    }),
  )
})
