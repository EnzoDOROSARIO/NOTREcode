import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin } from '@maocode/kernel'
import { localConnection } from '@maocode/sdk'
import { messagesList, messagesSend, type Thread, threadsCreate, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { runCommand } from '../src/app/commands.ts'
import { TuiModel, type Model, type Msg } from '../src/app/model.ts'
import { PromptHistory } from '../src/app/prompt-history.ts'
import { Text } from '../src/render/text.ts'
import { makeInputDecoder } from '../src/input/keys.ts'
import { charInput, keyInput, makeRawDriver, scratchHome } from './harness.ts'

/**
 * A send the kernel refuses gives the draft back: the composer cleared when the prompt went out holds exactly what it
 * cleared — the text, the caret and the collapsed paste blocks — the banner names the way back, and nothing the failed
 * send touched becomes a prompt to walk back to. (Work order S20, VISION §10.43.)
 */

/** The kernel's own send, refused before anything is posted: a real store, a failing `messages.send` impl. */
const refusingSend = definePlugin({
  id: 'send-failure',
  version: '0.0.0',
  operations: [messagesSend],
  setup: Effect.succeed([
    contribute(messagesSend).impl({
      name: 'refusing',
      strength: 'default',
      overrides: ['threads/sqlite'],
      run: () =>
        Effect.fail(
          new ThreadsStorageFailure({
            message: 'the message store refused the write',
            hint: 'free space on the disk, then send again',
          }),
        ),
    }),
  ]),
})

const human = { id: 'local', kind: 'human' as const, installation: null }

const base = (thread: Thread): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread],
  selected: thread.id,
})

/** The TUI's own loop over the raw decoder, with the commands it asked the runtime for. */
const drive = (start: Model) => {
  const tui = makeRawDriver(start)
  const decode = makeInputDecoder()
  /** Commands the update asked for since the last `take`, so a test sees one step's work. */
  let seen = 0
  const feed = (inputs: ReadonlyArray<Parameters<typeof decode>[0]>) => {
    for (const input of inputs) for (const event of decode(input)) tui.send({ _tag: 'Input', event })
  }
  return {
    get model() {
      return tui.model
    },
    get screen() {
      return tui.screen
    },
    send: tui.send,
    bytes: tui.bytes,
    type: (text: string) => feed(Text.graphemes(text).map(charInput)),
    press: (...ids: ReadonlyArray<string>) => feed(ids.map(keyInput)),
    take: () => {
      const commands = tui.commands.slice(seen)
      seen = tui.commands.length
      return commands
    },
  }
}

type Driven = ReturnType<typeof drive>
type Local = ReturnType<typeof localConnection>

/** Runs the commands one key asked for, and applies what the kernel answered, as the runtime does. */
const deliver = (connection: Local, tui: Driven, commands: ReadonlyArray<Parameters<typeof runCommand>[1]>) =>
  Effect.gen(function* () {
    const answered: Array<Msg> = []
    for (const command of commands) yield* runCommand(connection, command, msg => Effect.sync(() => void answered.push(msg)))
    for (const msg of answered) tui.send(msg)
    return answered
  })

describe('a failed send', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'gives the composer back the text it cleared, and the banner names the way to retry',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = localConnection({ home, project: null, capabilities: [], plugins: [refusingSend] })
          yield* Effect.addFinalizer(() => connection.close)
          const thread = yield* connection.invoke(threadsCreate, { title: 'Ship the flaky watcher fix' })

          const tui = drive(base(thread))
          tui.type('hello')
          tui.press('return')
          const commands = tui.take()
          assert.deepStrictEqual(
            commands.map(command => command._tag),
            ['SendAndRun'],
            'Enter asks the runtime to send the draft and start the turn',
          )
          assert.strictEqual(tui.model.composer.text, '', 'the composer clears while the send is out')

          const answered = yield* deliver(connection, tui, commands)
          assert.deepStrictEqual(
            answered.map(msg => msg._tag),
            ['Failed'],
            'the refusal is one banner, not a retry',
          )

          assert.strictEqual(tui.model.composer.text, 'hello', 'the draft the send cleared is back in the composer')
          assert.strictEqual(tui.model.composer.caret, 'hello'.length, 'with the caret where it was left')
          assert.include(tui.model.error, 'free space on the disk', 'the banner keeps the kernel’s hint')
          assert.include(tui.model.error, 'press enter to retry', 'and names the recovery the draft makes possible')
          assert.include(tui.screen, 'hello', 'the restored draft is drawn')
        }).pipe(Effect.scoped),
      // Boots a local runtime with SQLite: ~1.5 s here, more on a loaded worker.
      20_000,
    )
  })
})
