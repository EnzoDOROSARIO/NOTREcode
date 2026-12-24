import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Logger, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'
import type { KeeperSpec } from '../src/keeper/wire.ts'

/**
 * A native keeper beside the built-in one (`agent-runtimes.keeperProgram`), with real processes. The program itself is
 * built apart and is on no test machine by default, so a script stands for it here: what these cases hold is that a
 * turn never fails because of it.
 */

/** Starts a keeper with `script` as the native one (null: a path where nothing is), and reads the answer of a small CLI under it. */
const turnUnder = (script: ((paths: { readonly started: string }) => string) | null, needs: Partial<Pick<KeeperSpec, 'leftover'>> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'keeper-native-' })
    const program = path.join(home, 'notre-keeper')
    const started = path.join(home, 'started')
    const pictures = path.join(home, 'pictures')
    yield* fs.makeDirectory(pictures)
    if (script !== null) {
      yield* fs.writeFileString(program, `#!/bin/sh\necho "$$ $*" > '${started}'\n${script({ started })}\n`)
      yield* fs.chmod(program, 0o755)
    }
    const warnings: Array<string> = []
    const logger = Logger.make<unknown, void>(entry => {
      if (entry.logLevel === 'Warn') warnings.push(String(entry.message))
    })
    const record = yield* KeeperClient.start(spawner, {
      home,
      program,
      runId: 'run-native',
      binary: '/bin/sh',
      args: ['-c', `ls -d '${pictures}'`],
      cwd: home,
      env: { PATH: '/usr/bin:/bin', TOKEN: 'not-for-logs' },
      owner: { home, pid: host.pid },
      attachTimeoutMs: 30_000,
      listenTimeoutMs: 30_000,
      cleanup: [pictures],
      account: null,
      session: null,
      ...needs,
    }).pipe(Effect.provide(Logger.layer([logger])))
    yield* Effect.addFinalizer(() => host.signal({ pid: record.pid, signal: 'SIGKILL' }).pipe(Effect.ignore))
    const lines: Array<string> = []
    yield* KeeperClient.attach({
      record,
      authorize: Effect.void,
      launch: { input: null, end: true },
      onAttached: () => Effect.void,
      onLine: line => Effect.sync(() => lines.push(line.text)),
    }).pipe(Effect.scoped)
    const [pid = '', ...args] = (yield* fs.readFileString(started).pipe(Effect.orElseSucceed(() => ''))).trim().split(' ')

    return { home, program, pictures, lines, warnings, record, native: { pid: Number(pid), args: args.join(' ') } }
  })

const keeper = `${import.meta.dirname}/../src/keeper/keeper-main.ts`

describe('a native keeper', () => {
  it.live(
    'holds the turn, and is named after its run and home',
    () =>
      Effect.gen(function* () {
        const host = yield* Host
        const turn = yield* turnUnder(() => `exec '${host.execPath}' '${keeper}'`)
        assert.strictEqual(turn.record.pid, turn.native.pid)
        assert.strictEqual(turn.native.args, `run-native for ${turn.home}`)
        assert.deepStrictEqual(turn.lines, [turn.pictures])
        assert.deepStrictEqual(turn.warnings, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The keeper behind the script starts as a node process from source: seconds on a loaded machine.
    40_000,
  )

  it.live(
    'is not asked to hold a turn that needs what only the built-in one does',
    () =>
      Effect.gen(function* () {
        const turn = yield* turnUnder(() => 'exit 64', { leftover: { notice: 'waiting for a command', waitMs: 0 } })
        assert.strictEqual(turn.native.args, '', 'the native one never started')
        assert.deepStrictEqual(turn.lines, [turn.pictures])
        assert.deepStrictEqual(turn.warnings, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The built-in keeper starts as a node process from source: seconds on a loaded machine.
    40_000,
  )

  for (const fault of [
    { name: 'is not there', script: null, reason: 'could not be started' },
    { name: 'refuses what this server sends', script: () => 'exit 64', reason: 'different builds' },
    { name: 'never listens', script: () => 'exec sleep 600', reason: 'did not start listening within 5s' },
  ])
    it.live(
      `that ${fault.name} leaves the turn to the built-in one, with its folders, and says so`,
      () =>
        Effect.gen(function* () {
          const host = yield* Host
          const turn = yield* turnUnder(fault.script)
          assert.notStrictEqual(turn.record.pid, turn.native.pid)
          assert.deepStrictEqual(turn.lines, [turn.pictures], 'the CLI ran once, with the folders its turn made for it')
          assert.lengthOf(turn.warnings, 1)
          assert.include(turn.warnings[0], turn.program)
          assert.include(turn.warnings[0], fault.reason)
          assert.include(turn.warnings[0], 'notre config unset agent-runtimes.keeperProgram')
          assert.notInclude(turn.warnings[0], 'not-for-logs')
          if (fault.script !== null) assert.isFalse(yield* host.isAlive(turn.native.pid), 'nothing of the native one is left')
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      // The native one gets 5 s to listen, then the built-in one starts as a node process from source.
      50_000,
    )
})
