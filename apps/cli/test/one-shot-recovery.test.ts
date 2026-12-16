import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runKind, runsGet, runsStart } from '@notrecode/runs'
import { ConfigProvider, Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Schema, type Scope, Stdio, Stream, Terminal } from 'effect'
import { stdioOutput } from '../src/output.ts'
import { type CliRequirements, withCliRuntime } from '../src/runtime.ts'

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
      const reached = yield* Deferred.make<void>()
      const fixture = (park: boolean) =>
        definePlugin({
          id: 'fixture-strand',
          version: '1.0.0',
          setup: Effect.succeed(
            runKind({
              kind: 'fixture.strand',
              description: 'A real run that can strand before it returns.',
              input: Schema.Struct({}),
              output: Schema.String,
              run: () => (park ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)) : Effect.succeed('recovered')),
            }),
          ),
        })
      const runId = 'one-shot-read-run'
      const state = (kernel: KernelShape) => Effect.map(kernel.invoke(runsGet, { runId }), run => run.state)
      yield* withCliRuntime(
        ({ kernel }) =>
          Effect.gen(function* () {
            const driving = yield* Effect.forkChild(kernel.invoke(runsStart, { runId, kind: 'fixture.strand', input: {} }))
            yield* Deferred.await(reached)
            yield* Fiber.interrupt(driving)
            assert.strictEqual(yield* state(kernel), 'running')
          }),
        { capabilities: ['ai-accounts'], pluginLoad: 'off', recoverRuns: false, plugins: [fixture(true)] },
      )
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.makeDirectory(path.join(dirs.home, 'servers'), { recursive: true })
      yield* fs.writeFileString(path.join(dirs.home, 'servers', 'serve.lock'), JSON.stringify({ pid: process.pid }))
      yield* withCliRuntime(
        ({ kernel, runtime }) =>
          Effect.gen(function* () {
            assert.strictEqual(yield* state(kernel), 'running', 'this process adopted and drove the stranded run')
            assert.isTrue(Option.isNone(yield* runtime.recovery), 'this process ran boot recovery behind a live server')
          }),
        { capabilities: ['ai-accounts'], pluginLoad: surface.pluginLoad, plugins: [fixture(false)] },
      )
    }),
  )
})
