import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { denyNetworkProfile } from '@notrecode/host'
import { Effect, FileSystem, Path } from 'effect'
import { type ShellRunResult, shellRun } from '../src/contracts.ts'
import { sandboxExecCommand, seatbeltProfile } from '../src/sandbox-darwin.ts'
import { workspace } from './harness.ts'

/**
 * Real `sandbox-exec`, real writes, real sockets: this file is the proof that the macOS sandbox holds, so nothing here
 * is simulated. The profile and the command string are checked first — they are pure, and they are what a Mac without
 * the binary can still prove — then five cases run commands through it. `NodeServices` provides the temporary trees.
 */
const spawns = (count: number) => 20_000 + count * 4_000

/** The one path `sandbox.ts` probes on macOS: a machine without it has no mechanism to prove. */
const sandboxExec = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem

    return (yield* fs.exists('/usr/bin/sandbox-exec').pipe(Effect.orElseSucceed(() => false))) ? '/usr/bin/sandbox-exec' : undefined
  }).pipe(Effect.provide(NodeServices.layer)),
)

/** The one variant these tests read: a command that ran to completion, not a background job. */
const output = (result: ShellRunResult) => {
  if (result._tag !== 'Completed') throw new Error('expected the command to finish, got a background job')
  return result
}

/**
 * A workspace root and one directory outside it, both fresh. They live in the default temporary directory on purpose:
 * it is reached through `/var`, which is a symbolic link to `/private/var`, so these cases also prove the profile names
 * the path Seatbelt matches rather than the one the caller typed.
 */
const roots = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const base = yield* fs.makeTempDirectoryScoped({ prefix: 'shell-sandbox-darwin-' })
  const root = path.join(base, 'workspace')
  const outside = path.join(base, 'outside')
  yield* fs.makeDirectory(root, { recursive: true })
  yield* fs.makeDirectory(outside, { recursive: true })

  return { fs, path, root, outside }
})

describe('seatbelt profile', () => {
  it('denies every write but the workspace, each granted path and the devices a shell needs', () => {
    const profile = seatbeltProfile({ root: '/private/tmp/ws', allowWrite: ['/private/tmp/cache'], network: false })
    assert.include(profile, '(deny file-write*)')
    assert.include(profile, '(allow file-write* (subpath "/private/tmp/ws") (subpath "/private/tmp/cache") (literal "/dev/null")')
    assert.include(profile, '(literal "/dev/dtracehelper")')
    // Reads stay unrestricted: the profile allows everything and only narrows writes and the network.
    assert.isTrue(profile.startsWith('(version 1)(allow default)'), profile)
  })

  it('takes the deny-network rule from the plugin host profile, and drops it only when the network is granted', () => {
    assert.strictEqual(seatbeltProfile({ root: '/ws', allowWrite: [], network: false }).slice(0, denyNetworkProfile.length), denyNetworkProfile)
    assert.notInclude(seatbeltProfile({ root: '/ws', allowWrite: [], network: true }), '(deny network*)')
  })

  it('quotes a path that holds a quote, so it cannot end the rule it sits in', () => {
    assert.include(seatbeltProfile({ root: '/ws/with "quote"', allowWrite: [], network: false }), '(subpath "/ws/with \\"quote\\"")')
  })
})

describe('sandbox-exec command', () => {
  it('runs the command through /bin/sh -c inside the profile, which travels inline', () => {
    assert.strictEqual(
      sandboxExecCommand({ sandboxExec: '/usr/bin/sandbox-exec', profile: '(version 1)(allow default)', command: 'printf hi' }),
      `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /bin/sh -c 'printf hi'`,
    )
  })

  it('quotes a command that holds a quote, so it cannot break out of the shell word', () => {
    const quoted = sandboxExecCommand({ sandboxExec: '/usr/bin/sandbox-exec', profile: '(version 1)', command: "echo 'hi'" })
    assert.isTrue(quoted.endsWith("/bin/sh -c 'echo '\\''hi'\\'''"), quoted)
  })
})

describe.skipIf(globalThis.process.platform !== 'darwin')('shell.run inside the macOS sandbox', () => {
  it.live.skipIf(sandboxExec === undefined)(
    'mode enforce narrows writes to the workspace, and the output names the setting that grants a path',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const bound = yield* workspace({ root: context.root, tools: { sandbox: { mode: 'enforce' } } })
        const refusedPath = context.path.join(context.outside, 'refused')
        const refused = output(yield* bound.kernel.invoke(shellRun, { command: `touch ${refusedPath}` }))
        assert.notStrictEqual(refused.exitCode, 0)
        assert.match(refused.stderr, /Operation not permitted/u)
        assert.include(refused.stderr, 'shell-sandbox:')
        assert.include(refused.stderr, 'sandbox.allowWrite')
        assert.isFalse(yield* context.fs.exists(refusedPath), 'nothing was written outside the workspace')
        // The workspace itself stays writable, so an ordinary command still works inside the sandbox.
        const inside = output(yield* bound.kernel.invoke(shellRun, { command: 'printf sandboxed > inside.txt && cat inside.txt' }))
        assert.strictEqual(inside.stdout, 'sandboxed')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(2),
  )

  it.live.skipIf(sandboxExec === undefined)(
    'a path named in allowWrite is writable, and the rest of the disk still is not',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const target = context.path.join(context.outside, 'granted')
        const bound = yield* workspace({ root: context.root, tools: { sandbox: { mode: 'enforce', allowWrite: [context.outside] } } })
        const granted = output(yield* bound.kernel.invoke(shellRun, { command: `printf granted > ${target} && cat ${target}` }))
        assert.strictEqual(granted.stdout, 'granted')
        assert.strictEqual(yield* context.fs.readFileString(target), 'granted')
        const elsewhere = output(yield* bound.kernel.invoke(shellRun, { command: 'touch /sandbox-should-refuse' }))
        assert.match(elsewhere.stderr, /Operation not permitted/u)
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(2),
  )

  it.live.skipIf(sandboxExec === undefined)(
    'the network is refused unless it is granted: a loopback socket is denied, and reachable when it is granted',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        // A closed port tells the two apart without a server: the profile refuses the socket itself, the host refuses
        // the connection.
        const denied = yield* workspace({ root: context.root, tools: { sandbox: { mode: 'enforce' } } })
        const closed = output(yield* denied.kernel.invoke(shellRun, { command: '/usr/bin/nc -vz 127.0.0.1 1' }))
        assert.match(closed.stderr, /Operation not permitted/u)
        const granted = yield* workspace({ root: context.root, tools: { sandbox: { mode: 'enforce', network: true } } })
        const shared = output(yield* granted.kernel.invoke(shellRun, { command: '/usr/bin/nc -vz 127.0.0.1 1' }))
        assert.match(shared.stderr, /Connection refused/u)
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(2),
  )

  it.live.skipIf(sandboxExec === undefined)(
    'a configured cap is refused on macOS instead of running uncapped, and the hint names the way out',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const marker = context.path.join(context.root, 'ran.txt')
        const bound = yield* workspace({ root: context.root, tools: { sandbox: { mode: 'enforce', memoryMb: 256 } } })
        const error = yield* Effect.flip(bound.kernel.invoke(shellRun, { command: `printf ran > ${marker}` }))
        assert.strictEqual(error._tag, 'ShellFailure')
        if (error._tag !== 'ShellFailure') return
        assert.include(error.message, 'did not run')
        assert.include(error.message, 'macOS')
        assert.include(error.hint, `notre config set tools.sandbox '{"mode":"enforce"}'`)
        assert.isFalse(yield* context.fs.exists(marker), 'the command never ran uncapped')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(1),
  )

  it.live.skipIf(sandboxExec === undefined)(
    'an allowWrite path that does not exist refuses the call before anything runs',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const missing = context.path.join(context.outside, 'nowhere')
        const bound = yield* workspace({ root: context.root, tools: { sandbox: { mode: 'enforce', allowWrite: [missing] } } })
        const error = yield* Effect.flip(bound.kernel.invoke(shellRun, { command: 'printf ran > ran.txt' }))
        assert.strictEqual(error._tag, 'ShellFailure')
        if (error._tag !== 'ShellFailure') return
        assert.include(error.message, missing)
        assert.include(error.hint, 'sandbox.allowWrite')
        assert.isFalse(yield* context.fs.exists(context.path.join(context.root, 'ran.txt')))
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(1),
  )

  it.live(
    'mode off is the only unsandboxed run, and it behaves exactly as before',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const target = context.path.join(context.outside, 'unsandboxed')
        const bound = yield* workspace({ root: context.root, tools: { sandbox: { mode: 'off' } } })
        const result = output(yield* bound.kernel.invoke(shellRun, { command: `printf off > ${target} && cat ${target}` }))
        assert.strictEqual(result.stdout, 'off')
        assert.strictEqual(yield* context.fs.readFileString(target), 'off')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(1),
  )
})
