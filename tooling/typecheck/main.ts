#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@maocode/host'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { GateCache } from '../gate-cache/cache.ts'
import { typecheckInputs } from './inputs.ts'

/**
 * `node --run typecheck`: tsrs over the whole repository, skipped when nothing it reads has changed since its last green
 * run. TypeScript is a function of the sources, the tsconfigs and the pin in the lockfile, so an unchanged input set has
 * an unchanged verdict: the same work avoidance `regen --check` uses, on the same cache (`tooling/gate-cache`).
 *
 * Project-scoped runs are not the answer here, measured: tsrs takes no scope flag (`tsrs -p` cannot be mixed with files,
 * TS5042), and a narrowed tsconfig checks the packages it lists plus what they import — not the packages that import
 * them, which is exactly where a changed signature breaks. The full run is 1.4 s on this machine.
 */

const usage = `node tooling/typecheck/main.ts [--no-cache] [-- <tsrs flags>]

\`node --run typecheck\`: typecheck the whole repository with tsrs, unless nothing it reads has changed since its last
green run (the cache is under node_modules/.cache/maocode-gates).
--no-cache            run tsrs even when no input changed
-- <flags>             pass everything after -- to tsrs`

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/** tsrs reported a type error: its own output is above, and the run is red (a red run is never cached). */
class TypecheckFailed extends Schema.TaggedError<TypecheckFailed>()('TypecheckFailed', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

/** The repository root: `tooling/typecheck/main.ts` is two directories below it. */
const repoRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.resolve(import.meta.dirname, '..', '..')
})

/** tsrs runs as `node --run typecheck` always ran it: the same project, the same flags, plus whatever `--` adds. */
const typecheck = (extra: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const root = yield* repoRoot
      const args = ['--noEmit', '--fast', '-p', 'tsconfig.json', ...extra]
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, [path.join(root, 'node_modules', 'tsrs', 'bin', 'tsrs'), ...args], {
          cwd: root,
          stdin: 'ignore',
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      for (const line of `${stdout}${stderr}`.split('\n')) if (line !== '') yield* Console.error(line)
      if ((yield* handle.exitCode) !== 0)
        return yield* new TypecheckFailed({ message: 'tsrs found type errors', hint: 'Fix the errors above, then run node --run typecheck again.' })
      return true
    }),
  )

interface Arguments {
  readonly noCache: boolean
  readonly extra: ReadonlyArray<string>
}

const parse = (args: ReadonlyArray<string>): Effect.Effect<Arguments, UsageError> => {
  const separator = args.indexOf('--')
  const head = separator === -1 ? args : args.slice(0, separator)
  const unknown = head.filter(arg => arg !== '--no-cache')
  if (unknown.length > 0) return Effect.fail(new UsageError({ message: `unknown argument ${unknown.join(' ')}`, hint: usage }))
  return Effect.succeed({ noCache: head.includes('--no-cache'), extra: separator === -1 ? [] : args.slice(separator + 1) })
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* repoRoot
  const options = yield* parse((yield* (yield* Stdio.Stdio).args).filter(arg => arg !== ''))
  const text = yield* fs.readFileString(path.join(root, 'tsconfig.json'))
  const config = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ include: Schema.Array(Schema.String) })))(text)
  if (options.extra.length > 0) {
    yield* typecheck(options.extra)
    return
  }
  const outcome = yield* GateCache.runCached({
    scope: { gate: 'typecheck', root, globs: typecheckInputs(config.include), noCache: options.noCache },
    run: typecheck(options.extra),
  })
  if (outcome.cached) yield* Console.log('typecheck: skipped, no input changed since the last green run (--no-cache runs it)')
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
