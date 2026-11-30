import { assert, describe } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { Effect, Ref } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { claudeCodeProtocol, claudeCodeProtocolId, type ExternalEvent } from '../src/index.ts'
import { runExternalProcess } from '../src/process.ts'
import { live, messagesOf, scratch, session, spawns, textOf, threadWith } from './harness.ts'

/**
 * C7: a runtime's own `args` (a plugin file's `claudeCodeRuntime({ args })`, a distribution's `Claude permission flags`)
 * reach the CLI, ahead of the protocol's flags — the protocol appends `--resume` and the prompt last, so a flag a
 * runtime adds can never be read as one of the protocol's own values. The fake CLI echoes the argv it received
 * (`--fake-echo-argv`), which is what both cases read.
 */
const argvIn = (text: string) => {
  const start = text.indexOf('argv:[')
  assert.isAbove(start, -1, `the fake CLI did not echo its argv: ${text}`)
  return text.slice(start + 'argv:['.length, text.indexOf(']', start)).split(' ')
}

const textsOf = (events: ReadonlyArray<ExternalEvent>) => events.flatMap(event => (event._tag === 'Text' ? [event.text] : [])).join('\n')

/** What the runtime asked for, as argv: its own flags first, then the protocol's. */
const runtimeArgs = ['--fake-echo-argv', '--permission-mode', 'acceptEdits']

/** The flags `claudeCodeProtocol` adds; `--resume` follows them when the thread has a session to resume. */
const protocolFlags = ['-p', '--output-format', 'stream-json']

describe.concurrent('a runtime passes its own args to the CLI', () => {
  live(
    'the spawn puts the runtime args before the protocol flags',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const dirs = yield* scratch
        const seen = yield* Ref.make<ReadonlyArray<ExternalEvent>>([])
        const ran = yield* runExternalProcess(spawner, {
          binary: process.execPath,
          extraArgs: [dirs.fakeCli, ...runtimeArgs],
          cwd: dirs.workspace,
          environment: {},
          protocol: claudeCodeProtocol,
          prompt: 'read the readme',
          sessionId: null,
          model: null,
          exportDir: null,
          fullAccess: false,
          register: () => {},
          unregister: () => {},
          onEvents: events => Ref.update(seen, all => [...all, ...events]),
        })
        assert.strictEqual(ran.exitCode, 0, `the CLI exited ${ran.exitCode}: ${ran.stderr}`)
        const argv = argvIn(textsOf(yield* Ref.get(seen)))
        assert.deepStrictEqual(argv.slice(0, runtimeArgs.length), runtimeArgs)
        assert.deepStrictEqual(argv.slice(runtimeArgs.length, runtimeArgs.length + protocolFlags.length), protocolFlags)
      }),
    spawns(1),
  )

  live(
    "a runtime's `args` reach the CLI: the permission flag is on the process the turn starts",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            ...dirs,
            mode: 'protocols',
            providers: [
              {
                definition: {
                  id: 'claude-code',
                  description: 'Claude Code through `claude -p`, with the permission mode this runtime adds.',
                  protocol: claudeCodeProtocolId,
                  binary: process.execPath,
                  args: [dirs.fakeCli, ...runtimeArgs],
                },
                protocols: [claudeCodeProtocol],
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
            assert.strictEqual(run.state, 'completed')
            const argv = argvIn(textOf(yield* messagesOf(threadId)))
            assert.deepStrictEqual(argv.slice(0, runtimeArgs.length), runtimeArgs)
            assert.deepStrictEqual(argv.slice(runtimeArgs.length, runtimeArgs.length + protocolFlags.length), protocolFlags)
          }),
        )
      }),
    spawns(1),
  )
})
