import { agentLoopPlugin, agentSteer } from '@notrecode/agent-loop'
import type { ReplCalls } from '@notrecode/agent-loop/cli/turn'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { failure, Output } from '@notrecode/cli-plugin'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesList, threadsList } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Layer, Queue, Stdio, Stream, Terminal } from 'effect'
import { type ReplGenerated, replLoop, type ReplShell } from '../src/repl-loop.ts'

const model = 'scripted/default'

/** A line-mode terminal fed from a list: `readLine` returns each line, then fails like a closed stdin. */
const scriptedTerminal = (lines: ReadonlyArray<string>) =>
  Layer.effect(
    Terminal.Terminal,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<string, Terminal.QuitError>()
      for (const line of lines) yield* Queue.offer(queue, line)
      yield* Queue.fail(queue, new Terminal.QuitError({}))

      return Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Queue.take(queue),
        display: () => Effect.void,
      })
    }),
  )

/** A shell with no commands of its own: `/steer` belongs to the loop. */
const emptyShell: ReplShell<ReplGenerated, never> = {
  tableCommands: [],
  generatedCommands: Effect.succeed([]),
  generatedFor: () => Effect.succeed(undefined),
  slashFallback: () => Effect.void,
  runGenerated: () => Effect.void,
}

const silentOutput = Layer.succeed(Output, { write: () => Effect.void, line: () => Effect.void, status: () => Effect.void, diagnostic: () => Effect.void })

const refused = (error: unknown) => failure(String(error), 'This test makes typed calls on a real kernel.', 'operation_failed')

describe('a steer typed in a terminal whose connection drops before the answer', () => {
  it.live('is posted once, though the terminal sends the call again', () =>
    Effect.gen(function* () {
      const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: 'notrecode-cli-repl-' })
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        runsPlugin(),
        modelsPlugin(),
        scriptedModels({ turns: [{ text: ['first answer'] }, { text: ['second answer'] }, { text: ['third answer'] }] }),
        agentLoopPlugin({ defaultModel: model, agents: [{ id: 'default', tools: [] }] }),
      ])
      const calls: ReplCalls = {
        invoke: (operation, input) => {
          const sent = kernel.invoke(operation, input).pipe(Effect.mapError(refused))
          // The server ran it, its answer was lost, and the same call goes out on the next connection.
          return operation.id === agentSteer.id ? Effect.andThen(sent, sent) : sent
        },
        stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.mapError(refused)),
        invokeEncoded: id => Effect.fail(refused(id)),
        streamEncoded: id => Stream.fail(refused(id)),
      }
      const lines = ['/steer and one more', '/exit']
      yield* replLoop({
        calls,
        home,
        project: home,
        options: { agent: undefined, model: undefined, thread: undefined, continueLast: false, resumePick: false, initialPrompt: 'hello' },
        shell: emptyShell,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(`${lines.join('\n')}\n`)), stdinIsTerminal: Effect.succeed(false) }),
            scriptedTerminal(lines),
            silentOutput,
          ),
        ),
      )
      const [thread] = (yield* kernel.invoke(threadsList, {})).threads
      assert.isDefined(thread)
      const { messages } = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 50 })
      const steers = messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' && part.text === 'and one more' ? [part.text] : [])))
      assert.deepStrictEqual(steers, ['and one more'])
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' }))), Effect.orDie),
  )
})
