import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { runKind, runsGet, runsStart } from '@notrecode/runs'
import { ConfigProvider, Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Schema, type Scope, Stdio, Stream, SubscriptionRef, Terminal } from 'effect'
import { stdioOutput } from '../src/output.ts'
import { type CliRequirements, withCliRuntime } from '../src/runtime.ts'
import { makeProjectRuntimes } from '../src/shared-server/projects.ts'
import { makeSessionRegistry } from '../src/shared-server/sessions.ts'

/** What `start.ts` provides a command, over a fresh home and project. */
const environment = (dirs: { readonly home: string; readonly project: string }) =>
  Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { HOME: dirs.home, NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'off' } }),
    ),
    stdioOutput.pipe(Layer.provideMerge(Stdio.layerTest({ stdin: Stream.empty }))),
    Layer.succeed(
      Terminal.Terminal,
      Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Effect.die('not a terminal'),
        display: () => Effect.void,
      }),
    ),
  )

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-one-shot-' })
  const dirs = { home: path.join(root, 'home'), project: path.join(root, 'project') }
  yield* fs.makeDirectory(dirs.home, { recursive: true })
  yield* fs.makeDirectory(dirs.project, { recursive: true })

  return dirs
})

const live = (name: string, test: (dirs: { readonly home: string; readonly project: string }) => Effect.Effect<void, unknown, CliRequirements | Scope.Scope>) =>
  it.live(
    name,
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* test(dirs).pipe(Effect.provide(environment(dirs)))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

const runId = 'one-shot-read-run'
const state = (kernel: KernelShape) => Effect.map(kernel.invoke(runsGet, { runId }), run => run.state)

/** A run kind that parks forever on `parkOn` (so it can strand `running`), or finishes at once when driven again. */
const fixture = (parkOn?: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'fixture-strand',
    version: '1.0.0',
    setup: Effect.succeed(
      runKind({
        kind: 'fixture.strand',
        description: 'A real run that can strand before it returns.',
        input: Schema.Struct({}),
        output: Schema.String,
        run: () => (parkOn === undefined ? Effect.succeed('recovered') : Deferred.succeed(parkOn, undefined).pipe(Effect.andThen(Effect.never))),
      }),
    ),
  })

/** Leaves the run `running` with nobody driving it, as a server that died in the middle of a turn does. */
const strand = Effect.gen(function* () {
  const reached = yield* Deferred.make<void>()
  yield* withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const driving = yield* Effect.forkChild(kernel.invoke(runsStart, { runId, kind: 'fixture.strand', input: {} }))
        yield* Deferred.await(reached)
        yield* Fiber.interrupt(driving)
        assert.strictEqual(yield* state(kernel), 'running')
      }),
    { capabilities: ['ai-accounts'], pluginLoad: 'off', recoverRuns: false, plugins: [fixture(reached)] },
  )
})

/** Strands the run, then marks the home held by a live `notre serve` (this test process). */
const strandBehindLiveServer = (dirs: { readonly home: string }) =>
  Effect.gen(function* () {
    yield* strand
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(dirs.home, 'servers'), { recursive: true })
    yield* fs.writeFileString(path.join(dirs.home, 'servers', 'serve.lock'), JSON.stringify({ pid: process.pid }))
  })

/**
 * A one-shot `notre` command boots the runs plugin with boot recovery on by default. Behind a live `notre serve` that
 * adopted every stranded run, that recovery claims the run, drives it in the query's own process, and dies with the
 * query: each query spent one `maxRedrives` and the run failed with "restarts did not get it past the same point". The
 * `notre mcp serve` a Claude Code turn starts stays open only while that turn runs: it recovered the server's runs too,
 * drove them beside the server and failed them when its turn ended (thread 77c9093f, 2026-12-15).
 */
const surfaces = [
  { name: 'a one-shot CLI command', pluginLoad: 'off' },
  { name: 'an open surface that is not the server (notre mcp serve)', pluginLoad: 'config' },
] as const

describe.each(surfaces)('$name behind a live server', surface => {
  live('runs no boot recovery and leaves a stranded run to the server that holds the home', dirs =>
    Effect.gen(function* () {
      yield* strandBehindLiveServer(dirs)
      yield* withCliRuntime(
        ({ kernel, runtime }) =>
          Effect.gen(function* () {
            assert.strictEqual(yield* state(kernel), 'running', 'this process adopted and drove the stranded run')
            assert.isTrue(Option.isNone(yield* runtime.recovery), 'this process ran boot recovery behind a live server')
          }),
        { capabilities: ['ai-accounts'], pluginLoad: surface.pluginLoad, plugins: [fixture()] },
      )
    }),
  )
})

/**
 * The shared-server daemon boots each project's runtime with the installation's plugin config, but it is not `notre
 * serve`: its kernel lacks serve's server-only built-ins (fleet). Recovering behind a live server, it would claim serve's
 * stranded runs and fail each with "stopped at a restart: fleet@1.0.0 is no longer loaded", as `notre mcp serve` did
 * (2026-12-16 11:11).
 */
describe('the shared-server daemon behind a live server', () => {
  live('boots a project without recovering the runs of the home the server holds', dirs =>
    Effect.gen(function* () {
      yield* strandBehindLiveServer(dirs)
      const runtimes = yield* makeProjectRuntimes({
        pid: 4242,
        build: 'test-build',
        token: 'scratch-token',
        maxProjects: 1,
        projectIdleMs: 60_000,
        graceMs: 1_000,
        draining: yield* SubscriptionRef.make(false),
        sessions: yield* makeSessionRegistry,
        home: dirs.home,
        scriptedModelFile: undefined,
        drain: Effect.void,
      })
      const handle = yield* runtimes.acquire(dirs.project)
      assert.isTrue(Option.isNone(yield* handle.runtime.recovery), 'the daemon ran boot recovery behind a live server')
      assert.strictEqual(yield* state(handle.kernel).pipe(withInvocation(human('local', { scope: { project: dirs.project } }))), 'running')
      yield* runtimes.release(handle)
    }),
  )
})

/**
 * On 2026-12-25 a server that ran out of memory was started again while two of its turns still worked. The new server took
 * both back and waited for them to end before it recorded its address: for over half an hour no agent's tool call and no
 * `notre serve --restart` could find it, though the page answered.
 */
describe('a server started again after a crash', () => {
  live('goes on to record its address while the turn it took back still runs', dirs =>
    Effect.gen(function* () {
      yield* strand
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.makeDirectory(path.join(dirs.home, 'secrets'), { recursive: true })
      yield* fs.writeFileString(path.join(dirs.home, 'secrets', 'SERVER_OWNER'), 'scratch-token', { mode: 0o600 })
      yield* fs.writeFileString(
        path.join(dirs.home, 'config.json'),
        JSON.stringify({ server: { tokens: [{ token: 'secret:SERVER_OWNER', participant: { id: 'owner', kind: 'human' } }] } }),
      )
      const takenBack = yield* Deferred.make<void>()
      const served = yield* withCliRuntime(
        // What `notre serve` does from here on is record and print its address.
        ({ kernel }) => Effect.andThen(Deferred.await(takenBack), state(kernel)),
        {
          capabilities: ['ai-accounts'],
          pluginLoad: 'off',
          mode: 'server',
          server: { host: '127.0.0.1', port: 0 },
          plugins: [fixture(takenBack)],
        },
      ).pipe(Effect.timeoutOption('20 seconds'))
      assert.deepStrictEqual(served, Option.some('running'), 'the server waited for the turn it took back')
    }),
  )
})
