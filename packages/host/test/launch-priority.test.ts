import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Schema } from 'effect'
import { ChildProcess } from 'effect/process'
import { Host, LaunchPriority } from '../src/index.ts'
import { nodeHost } from '../src/node.ts'

/**
 * `LaunchPriority` is the one place that decides how an agent's command tree sits in the machine's schedule
 * (orchestrator's decision, 2026-12-22; the owner may veto). What matters here is the shape of the launch, not the spawn:
 * `nice` has to be the wrapper, with the
 * program and its arguments untouched behind it, because `nice` execs and the pid notrecode holds is then the
 * program's own — a stop, a signal and a keeper re-attach all follow that pid.
 */

/** A host at `own` niceness: normal unless a case says otherwise, since the machine that runs this may lower its tests. */
const asPlatform = (platform: string, own = 0) => Effect.provideService(Host, { ...nodeHost, platform, niceness: () => Effect.succeed(own) })

const standard = (command: ChildProcess.Command) => {
  if (!ChildProcess.isStandardCommand(command)) throw new Error('a launch is one command, never a pipeline')
  return command
}

/** The program every case launches: a file that is really there, since a niced launch looks the program up first. */
const program = process.execPath

const launchOf = (input: { readonly priority: number | null | undefined; readonly platform: string; readonly binary?: string; readonly own?: number }) =>
  Effect.gen(function* () {
    const command = yield* LaunchPriority.launch({
      priority: input.priority,
      binary: input.binary ?? program,
      args: ['-p', 'hello world'],
      options: { cwd: '/workspace', extendEnv: false },
    })

    return standard(command)
  }).pipe(Effect.provide(NodeServices.layer), asPlatform(input.platform, input.own))

describe('a launch runs below the owner\u2019s apps', () => {
  it.effect('wraps the program in nice at the setting, keeping the program and its arguments whole', () =>
    Effect.gen(function* () {
      const command = yield* launchOf({ priority: 10, platform: 'darwin' })
      assert.strictEqual(command.command, 'nice')
      assert.deepStrictEqual([...command.args], ['-n', '10', program, '-p', 'hello world'])
      // The rest of the launch is the one the caller asked for: `nice` changes the schedule alone.
      assert.strictEqual(command.options.cwd, '/workspace')
      assert.strictEqual(command.options.extendEnv, false)
    }),
  )

  it.effect('adds only what is missing when the launcher runs lowered itself, so priorities never add up', () =>
    Effect.gen(function* () {
      const same = yield* launchOf({ priority: 10, platform: 'darwin', own: 10 })
      assert.strictEqual(same.command, program, 'a server at 10 starts an agent at 10, not at 20')
      const further = yield* launchOf({ priority: 19, platform: 'linux', own: 10 })
      assert.deepStrictEqual([...further.args], ['-n', '9', program, '-p', 'hello world'])
      const lower = yield* launchOf({ priority: 10, platform: 'linux', own: 15 })
      assert.strictEqual(lower.command, program, 'no launch can raise a priority')
    }),
  )

  it.effect('spawns the program itself when the setting is off', () =>
    Effect.gen(function* () {
      const command = yield* launchOf({ priority: null, platform: 'darwin' })
      assert.strictEqual(command.command, program)
      assert.deepStrictEqual([...command.args], ['-p', 'hello world'])
    }),
  )

  it.effect('spawns the program itself on a platform with no nice, whatever the setting says', () =>
    Effect.gen(function* () {
      const command = yield* launchOf({ priority: 10, platform: 'win32' })
      assert.strictEqual(command.command, program)
      assert.deepStrictEqual([...command.args], ['-p', 'hello world'])
    }),
  )

  it.effect('refuses a niced launch whose program nothing installed, where the spawn would have said so', () =>
    Effect.gen(function* () {
      // With `nice` in front the spawn would succeed and the child exit 127: the launch looks the program up instead, so
      // the caller shows the "could not start" message it always showed.
      const failure = yield* Effect.flip(launchOf({ priority: 10, platform: 'darwin', binary: 'notrecode-no-such-cli-4f2a' }))
      if (failure._tag !== 'LaunchMissing') assert.fail(`a missing program failed as ${failure._tag}`)
      assert.strictEqual(failure.program, 'notrecode-no-such-cli-4f2a')
      assert.strictEqual(failure.message, 'it is not installed, or not on this PATH')
    }),
  )

  it.effect('leaves a program nothing installed to the spawn when the setting is off, as it always did', () =>
    Effect.gen(function* () {
      const command = yield* launchOf({ priority: null, platform: 'darwin', binary: 'notrecode-no-such-cli-4f2a' })
      assert.strictEqual(command.command, 'notrecode-no-such-cli-4f2a')
    }),
  )

  it.effect('leaves a shell line whole, with nice in front of the shell', () =>
    Effect.gen(function* () {
      const niced = yield* LaunchPriority.launchScript({
        priority: 10,
        script: 'pnpm dev | tee log.txt',
        options: { cwd: '/workspace', detached: true },
      })
      const command = standard(niced)
      assert.strictEqual(command.command, 'nice')
      assert.deepStrictEqual([...command.args], ['-n', '10', '/bin/sh', '-c', 'pnpm dev | tee log.txt'])
      // The pipe belongs to the script: the shell option would wrap the launch a second time.
      assert.strictEqual(command.options.shell, false)
    }).pipe(asPlatform('darwin')),
  )

  it.effect('leaves a shell line as the runtime always ran it when the setting is off', () =>
    Effect.gen(function* () {
      const plain = yield* LaunchPriority.launchScript({ priority: null, script: 'pnpm dev', options: { cwd: '/workspace' } })
      const command = standard(plain)
      assert.strictEqual(command.command, 'pnpm dev')
      assert.strictEqual(command.options.shell, true)
    }),
  )
})

describe('the priority a launch uses', () => {
  it('is the setting on macOS and Linux, and nothing elsewhere', () => {
    assert.strictEqual(LaunchPriority.added({ priority: 10, platform: 'darwin', own: 0 }), 10)
    assert.strictEqual(LaunchPriority.added({ priority: 19, platform: 'linux', own: undefined }), 19)
    assert.strictEqual(LaunchPriority.added({ priority: 10, platform: 'win32', own: 0 }), null)
    assert.strictEqual(LaunchPriority.added({ priority: 10, platform: 'unknown', own: 0 }), null)
  })

  it('is off when nothing set one', () => {
    assert.strictEqual(LaunchPriority.added({ priority: null, platform: 'darwin', own: 0 }), null)
    assert.strictEqual(LaunchPriority.added({ priority: undefined, platform: 'linux', own: 0 }), null)
  })

  it('decodes off, and a value from 1 to 19, and nothing else', () => {
    const accepted = (value: number | null) => Option.isSome(Schema.decodeUnknownOption(LaunchPriority.setting)(value))
    assert.isTrue(accepted(null))
    assert.isTrue(accepted(1))
    assert.isTrue(accepted(19))
    assert.isFalse(accepted(0))
    assert.isFalse(accepted(20))
    assert.isFalse(accepted(10.5))
    // Ten by default, so an installation that sets nothing gets the whole command tree out of the owner's way.
    assert.strictEqual(LaunchPriority.default, 10)
  })
})
