import * as NodeServices from '@effect/platform-node/NodeServices'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { Clock, Config, Console, Effect, FileSystem, Option, Path } from 'effect'
import { type IndexReport, sessionsEnable, sessionsImportRecent, sessionsIndex } from '../src/contracts.ts'
import { sessionsPlugin } from '../src/index.ts'

/**
 * What the session archive costs on a real Claude Code projects tree: the first `sessions.index`, a re-run over the
 * same unchanged files, then `sessions.importRecent { limit: 3 }`. Read-only: point it at a copy of the tree, never at
 * `~/.claude/projects` (`cp -cR` clones it without spending disk).
 *
 *   SESSIONS_BENCH_HOME=/tmp/sessions-sample-bench node plugins/sessions/bench/import-recent.ts
 *
 * `index (again)` on an unchanged tree is the number that matters: every file it re-reads is a file the lookup missed.
 */
const invocation: Invocation = { participant: { id: 'bench', kind: 'human' }, scope: {}, correlationId: 'bench' }

const reportLine = (report: IndexReport) =>
  `scanned ${report.scanned} · indexed ${report.indexed} · unchanged ${report.unchanged} · removed ${report.removed} · unsupported ${report.unsupported} · failed ${report.failed.length}`

const bench = (pluginsHome: string) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([threadsPlugin, sessionsPlugin({ home: pluginsHome })])
    const timed = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>, detail: (value: A) => string) =>
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis
        const value = yield* effect
        const elapsed = (yield* Clock.currentTimeMillis) - started
        yield* Console.log(`${name.padEnd(26)} ${(elapsed / 1000).toFixed(2).padStart(7)} s · ${detail(value)}`)
      })
    yield* kernel.invoke(sessionsEnable, { source: 'claude', enabled: true })
    yield* timed('index (first run)', kernel.invoke(sessionsIndex, { source: 'claude' }), reportLine)
    yield* timed('index (again)', kernel.invoke(sessionsIndex, { source: 'claude' }), reportLine)
    yield* timed('importRecent (limit 3)', kernel.invoke(sessionsImportRecent, { limit: 3 }), value => `imported ${value.imported.length}`)
  }).pipe(withInvocation(invocation))

const main = Effect.gen(function* () {
  const home = Option.getOrUndefined(yield* Config.option(Config.String('SESSIONS_BENCH_HOME')))
  if (home === undefined)
    return yield* Effect.fail(new Error('usage: SESSIONS_BENCH_HOME=<home-holding-.claude/projects> node plugins/sessions/bench/import-recent.ts'))
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'sessions-bench-' })
  yield* bench(home).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(root, 'bench.sqlite') })))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie)

await Effect.runPromise(main)
