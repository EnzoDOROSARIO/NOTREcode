import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Host } from '@notrecode/host'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { claudeCodeProtocol } from '../src/index.ts'
import { codexAppServerThread } from '../src/protocols.ts'
import { runExternalProcess } from '../src/process.ts'
import { live, scratch, session, spawns, threadWith } from './harness.ts'

/**
 * The priority an agent's command tree runs at, end to end (orchestrator's decision, 2026-12-22; the owner may veto).
 * The setting has to reach the launch as "no `nice` at all" when it is off, and a launch that cannot find its program
 * has to say so the way it did before `nice` stood in front of it.
 */

/** A program name nothing installed: with `nice` in front, the spawn would succeed and the child exit 127. */
const absent = 'notrecode-no-such-cli-4f2a'

const request = (binary: string) => ({
  binary,
  extraArgs: [],
  environment: {},
  protocol: claudeCodeProtocol,
  prompt: 'work',
  sessionId: null,
  model: null,
  exportDir: null,
  approvalMode: 'ask' as const,
  launchPriority: 10,
  register: () => undefined,
  unregister: () => undefined,
  onEvents: () => Effect.void,
})

/**
 * The command this boot launched its CLI with, out of everything it spawned: the fake CLI's path is in its arguments,
 * whichever wrapper a worker also puts around a spawn.
 */
const commandOf = (commands: ReadonlyArray<ChildProcess.Command>, cli: string) => {
  for (const command of commands) {
    if (!ChildProcess.isStandardCommand(command)) continue
    if (command.args.some(word => String(word) === cli)) return command
  }
  assert.fail(`the boot never launched ${cli}: ${JSON.stringify(commands.map(command => command._tag))}`)
}

/**
 * Every command a boot asked its spawner for, with the runtime's own `launchPriority`. The boot is told it runs at normal
 * priority: the fleet starts its test runs at 19, where a launch rightly adds no `nice` (`LaunchPriority.added`).
 */
const launchesOf = (launchPriority: number | null | undefined) =>
  Effect.gen(function* () {
    const seen: Array<ChildProcess.Command> = []
    const dirs = yield* scratch
    const host = yield* Host
    yield* session(
      {
        ...dirs,
        mode: 'claude',
        runtimeOptions: launchPriority === undefined ? {} : { launchPriority },
        // The real spawner wrapped: the fake CLI still runs, and what the launch asked for is kept.
        spawner: real =>
          ChildProcessSpawner.make(command =>
            Effect.andThen(
              Effect.sync(() => seen.push(command)),
              real.spawn(command),
            ),
          ),
      },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const threadId = yield* threadWith('say hello')
        const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
        assert.strictEqual(started.state, 'completed')
      }),
    ).pipe(Effect.provideService(Host, { ...host, niceness: () => Effect.succeed(0) }))

    return { commands: seen, cli: dirs.fakeCli }
  })

describe('the niceness an agent starts at', () => {
  live(
    'unset launches through nice, and off in the setting reaches the launch as no nice at all',
    () =>
      Effect.gen(function* () {
        const started = yield* launchesOf(undefined)
        const offStarted = yield* launchesOf(null)
        const byDefault = commandOf(started.commands, started.cli)
        // Off is a value a person set, not an absent setting: it must not fall back to the default.
        const off = commandOf(offStarted.commands, offStarted.cli)
        assert.strictEqual(byDefault.command, 'nice')
        assert.deepStrictEqual(
          byDefault.args.slice(0, 2).map(word => String(word)),
          ['-n', '10'],
        )
        // The program and its own arguments follow whole, so `nice` execs the CLI itself and the pid stays the CLI's.
        assert.strictEqual(String(byDefault.args[2]), process.execPath)
        assert.strictEqual(String(byDefault.args[3]), started.cli)
        assert.strictEqual(off.command, process.execPath)
        assert.strictEqual(String(off.args[0]), offStarted.cli)
      }),
    spawns(2),
  )

  live(
    'a CLI nothing installed still says it could not start, and names the next step',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const dirs = yield* scratch
        const failure = yield* Effect.flip(runExternalProcess(spawner, { ...request(absent), cwd: dirs.workspace }))
        assert.include(failure.message, `could not start ${absent}`)
        assert.include(failure.message, 'not on this PATH')
        assert.include(failure.hint, `"${absent}" is on PATH`)
      }),
    spawns(0),
  )

  live(
    'a CLI nothing installed is named the same way with the setting off, and from a server that runs lowered itself',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const host = yield* Host
        const dirs = yield* scratch
        // Neither launch has `nice` in front, so nothing but the launch itself can say why the program did not start.
        for (const { launchPriority, own } of [
          { launchPriority: null, own: 0 },
          { launchPriority: 10, own: 19 },
        ]) {
          const failure = yield* Effect.flip(runExternalProcess(spawner, { ...request(absent), launchPriority, cwd: dirs.workspace })).pipe(
            Effect.provideService(Host, { ...host, niceness: () => Effect.succeed(own) }),
          )
          assert.strictEqual(failure.message, `could not start ${absent}: it is not installed, or not on this PATH`)
          assert.include(failure.hint, `"${absent}" is on PATH`)
        }
      }),
    spawns(0),
  )

  live(
    'a Codex app-server nothing installed says it could not start, naming the app-server',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const dirs = yield* scratch
        const failure = yield* Effect.flip(Effect.scoped(codexAppServerThread({ spawner, binary: absent, cwd: dirs.workspace, launchPriority: 10 })))
        assert.include(failure.message, `could not start ${absent} app-server`)
        assert.include(failure.message, 'not on this PATH')
        assert.include(failure.hint, 'Install Codex')
      }),
    spawns(0),
  )

  live(
    'a kept turn whose CLI nothing installed reports the same thing from inside its keeper',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const dirs = yield* scratch
        // The keeper reports a CLI that never started as the turn's end, not as a thrown failure: the signal is what the
        // person reads, and it carries the same sentence the in-process spawn shows.
        const ended = yield* runExternalProcess(spawner, {
          ...request(absent),
          cwd: dirs.workspace,
          keeper: { home: dirs.home, runId: 'missing-binary', account: null, cleanup: [], attachTimeoutMs: 10_000, authorize: Effect.void },
        })
        assert.isNull(ended.exitCode)
        assert.include(ended.signal ?? '', 'could not start')
        assert.include(ended.signal ?? '', 'not on this PATH')
      }),
    spawns(2),
  )
})
