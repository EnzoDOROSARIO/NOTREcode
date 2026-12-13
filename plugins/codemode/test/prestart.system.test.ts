import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { layer } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Duration, Effect, Exit, Layer, Option, Path, Schedule, Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SandboxUnavailable } from '../src/contracts.ts'
import { makePrestart } from '../src/prestart.ts'
import type { CallReply } from '../src/sandbox.ts'
import { defaultLimits, makeSandbox, type Sandbox } from '../src/sandbox.ts'
import { kernelLayer, makeLedger } from './harness.ts'

/** One pre-started child is a `node --permission` boot (~90 ms on this Mac) plus the test's own process calls. */
const processTimeout = 30_000

const answer: CallReply = { ok: true, value: null }

const run = (sandbox: Sandbox, code: string) => sandbox.execute({ code, operations: [], limits: defaultLimits, call: () => Effect.succeed(answer) })

const valueOf = (outcome: { readonly ok: boolean; readonly value: unknown; readonly error: unknown }) => {
  assert.isTrue(outcome.ok, `program failed: ${JSON.stringify(outcome.error)}`)
  return outcome.value
}

/** Polls a signal (a pid, a process table) until it settles: the state is owned by a child process, not by us. */
const eventually = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean, claim: string) =>
  read.pipe(
    Effect.repeat({ until: done, schedule: Schedule.spaced(Duration.millis(10)) }),
    Effect.timeoutOption(Duration.seconds(10)),
    Effect.flatMap(Option.match({ onNone: () => Effect.die(`timed out after 10 s: ${claim}`), onSome: Effect.succeed })),
  )

const alive = (pid: number) => Effect.flatMap(Host, host => host.isAlive(pid))

const dead = (pid: number) => eventually(alive(pid), isAlive => !isAlive, `process ${pid} should have exited`)

/**
 * Pids of sandbox children started with this heap cap, read from the process table (`ps`), not from the plugin. Test
 * files share one process under the threads pool, so the cap, unique per kernel here, tells this test's children apart.
 */
const sandboxChildren = (maxMemoryMb: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const table = yield* spawner.string(ChildProcess.make('ps', ['-A', '-o', 'pid=,args=']))

    return table
      .split('\n')
      .map(line => line.trim().split(/\s+/u))
      .filter(([, ...args]) => args.includes(`--max-old-space-size=${maxMemoryMb}`) && args.some(arg => arg.endsWith('sandbox-runner.ts')))
      .map(([pid]) => Number(pid))
  })

/** The idle child's pid, once the slot has one; the slot's own ready signal, no sleep. */
const idlePid = (sandbox: Sandbox) => eventually(sandbox.prestarted, Option.isSome, 'no idle child became ready').pipe(Effect.map(Option.getOrThrow))

describe('pre-started sandbox child', () => {
  it.live(
    'the codemode plugin starts no child by default, and with prestart on keeps one warm and kills it on unload',
    () =>
      Effect.gen(function* () {
        // The default kernel is built first: had it started a child, it would be up by the time the second one's is.
        const defaults = yield* Scope.make()
        yield* Layer.build(kernelLayer({ ledger: yield* makeLedger, settings: { limits: { maxMemoryMb: 121 } } })).pipe(
          Effect.provideService(Scope.Scope, defaults),
        )
        const warm = yield* Scope.make()
        yield* Layer.build(kernelLayer({ ledger: yield* makeLedger, settings: { prestart: true, limits: { maxMemoryMb: 122 } } })).pipe(
          Effect.provideService(Scope.Scope, warm),
        )
        const [pid] = yield* eventually(sandboxChildren(122), pids => pids.length > 0, 'the plugin with prestart on started no idle sandbox child')
        assert.deepStrictEqual(yield* sandboxChildren(121), [], 'the plugin with default settings keeps no child')
        assert.deepStrictEqual(yield* sandboxChildren(122), [pid], 'prestart keeps exactly one child')
        yield* Scope.close(warm, Exit.void)
        yield* dead(pid ?? 0)
        yield* Scope.close(defaults, Exit.void)
      }).pipe(Effect.provide(NodeServices.layer)),
    processTimeout,
  )

  it.live(
    'with prestart on, an idle child is waiting before the first program and a new one replaces it after a claim',
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeSandbox({ prestart: true })
        const first = yield* idlePid(sandbox)
        assert.isTrue(yield* alive(first), 'the idle child is a live process before any program ran')

        const output = yield* run(sandbox, 'return 1')
        assert.strictEqual(valueOf(output), 1)

        yield* dead(first)
        const second = yield* idlePid(sandbox)
        assert.notStrictEqual(second, first, 'the child that ran one program is never handed a second one')
        assert.isTrue(yield* alive(second))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    processTimeout,
  )

  it.live(
    'with prestart off (the default), no child exists until a program runs',
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeSandbox()
        assert.isTrue(Option.isNone(yield* sandbox.prestarted), 'nothing is started before a program')

        const output = yield* run(sandbox, 'return 1')
        assert.strictEqual(valueOf(output), 1)
        assert.isTrue(Option.isNone(yield* sandbox.prestarted), 'a cold program does not leave a child behind')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    processTimeout,
  )

  it.live(
    'programs on pre-started children do not share state',
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeSandbox({ prestart: true })
        yield* idlePid(sandbox)
        const first = yield* run(sandbox, 'globalThis.leak = 1; return typeof globalThis.leak')
        assert.strictEqual(valueOf(first), 'number')

        yield* idlePid(sandbox)
        const second = yield* run(sandbox, 'return typeof globalThis.leak')
        assert.strictEqual(valueOf(second), 'undefined', 'the second program runs in a fresh child')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    processTimeout,
  )

  it.live(
    'an idle child that died is skipped and the program still runs',
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeSandbox({ prestart: true })
        const pid = yield* idlePid(sandbox)
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        yield* spawner.string(ChildProcess.make('kill', ['-9', String(pid)]))
        yield* dead(pid)

        const output = yield* run(sandbox, 'return 1')
        assert.strictEqual(valueOf(output), 1, 'the cold path ran the program instead of the dead child')

        const replacement = yield* idlePid(sandbox)
        assert.notStrictEqual(replacement, pid)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    processTimeout,
  )

  it.live(
    'closing the owner scope kills the idle child',
    () =>
      Effect.gen(function* () {
        const owner = yield* Scope.make()
        const pid = yield* makeSandbox({ prestart: true }).pipe(Effect.provideService(Scope.Scope, owner), Effect.flatMap(idlePid))
        assert.isTrue(yield* alive(pid))
        yield* Scope.close(owner, Exit.void)
        yield* dead(pid)

        // The plugin-level variant: the kernel's setup scope is the owner of a pre-started child. A probe plugin keeps
        // one idle `sleep` child through the same `makePrestart`; disposing the kernel must kill it. `codemode({ prestart:
        // true })` builds that slot in the same setup scope, and the sandbox-level case above proves the wiring.
        const announced = yield* Deferred.make<number>()
        const probe = definePlugin({
          id: 'prestart-owner-probe',
          version: '0.0.0',
          setup: Effect.gen(function* () {
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            const prestart = yield* makePrestart({
              spawn: spawner
                .spawn(ChildProcess.make('sleep', ['60']))
                .pipe(Effect.mapError(error => new SandboxUnavailable({ message: error.message, hint: 'the probe sleep did not start' }))),
            })
            const scope = yield* Effect.scope
            yield* prestart.pid.pipe(
              Effect.flatMap(idle => Option.match(idle, { onNone: () => Effect.void, onSome: pid => Deferred.succeed(announced, pid) })),
              Effect.forkIn(scope),
            )

            return []
          }),
        })
        const kernelScope = yield* Scope.make()
        yield* Layer.build(layer([probe]).pipe(Layer.provide(NodeServices.layer), Layer.orDie)).pipe(Effect.provideService(Scope.Scope, kernelScope))
        const sleeping = yield* Deferred.await(announced).pipe(Effect.timeout(Duration.seconds(10)))
        assert.isTrue(yield* alive(sleeping), 'the plugin started one idle child')
        yield* Scope.close(kernelScope, Exit.void)
        yield* dead(sleeping)
      }).pipe(Effect.provide(NodeServices.layer)),
    processTimeout,
  )
})

/**
 * The pre-started sandbox relies on the runner exiting when its parent's stdin pipe closes (a SIGKILL of the parent runs
 * no finalizer). This one pins that existing runner behaviour: it passes before and after prestart lands.
 */
describe('sandbox runner idle lifetime (pins existing behaviour)', () => {
  it.live(
    "an idle child exits when its parent's pipe closes",
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const host = yield* Host
        const path = yield* Path.Path
        const runner = yield* path.fromFileUrl(new URL('../src/sandbox-runner.ts', import.meta.url))
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            host.execPath,
            [
              '--permission',
              `--allow-fs-read=${runner}`,
              '--disallow-code-generation-from-strings',
              '--no-warnings',
              `--max-old-space-size=${defaultLimits.maxMemoryMb}`,
              runner,
            ],
            { env: {}, extendEnv: false },
          ),
        )
        // No start line: the child idles on stdin, exactly like a pre-started one whose parent died.
        yield* Stream.run(Stream.empty, handle.stdin)
        assert.strictEqual(yield* handle.exitCode, 0)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    processTimeout,
  )
})
