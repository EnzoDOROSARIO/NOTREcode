import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { makeServerPool } from '../src/lsp/servers.ts'
import { fakeLspSource } from './harness.ts'

interface ServerLog {
  readonly started: ReadonlyArray<number>
  readonly stopped: ReadonlyArray<number>
  readonly events: ReadonlyArray<{ readonly kind: string; readonly pid: number }>
}

const parseLog = (text: string): ServerLog => {
  const lines = text
    .split('\n')
    .filter(line => line !== '')
    .map(line => line.split(' '))
  const pidsOf = (event: string) => lines.filter(([kind]) => kind === event).map(([, pid]) => Number(pid))
  const events = lines.map(([kind = '', pid = '0']) => ({ kind, pid: Number(pid) }))
  return { started: pidsOf('start'), stopped: pidsOf('stop'), events }
}

/** Every server the pool starts logs `start <pid>`, and `stop <pid>` when the pool terminates it. */
const withPool = (
  diagnostics: NonNullable<CodeIntelSettings['diagnostics']>,
  use: (input: {
    readonly start: (root: string) => Effect.Effect<void, unknown>
    readonly log: () => Effect.Effect<ServerLog, unknown>
    readonly stopped: (pid: number) => Effect.Effect<void, unknown>
    readonly roots: ReadonlyArray<string>
  }) => Effect.Effect<void, unknown>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-pool-' })
      yield* fs.writeFileString(path.join(home, 'fake-lsp.mjs'), fakeLspSource)
      const log = path.join(home, 'pids.log')
      const wrapper = path.join(home, 'server.mjs')
      yield* fs.writeFileString(
        wrapper,
        [
          "import { appendFileSync } from 'node:fs'",
          `const log = ${JSON.stringify(log)}`,
          'appendFileSync(log, `start ${process.pid}\\n`)',
          "process.on('exit', () => appendFileSync(log, `stop ${process.pid}\\n`))",
          'const exit = process.exit.bind(process)',
          'process.exit = code => { setTimeout(() => exit(code), 200) }',
          "for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(0))",
          "process.stdin.on('end', () => process.exit(0))",
          "await import('./fake-lsp.mjs')",
        ].join('\n'),
      )
      const roots = yield* Effect.forEach(['a', 'b', 'c'], name => Effect.as(fs.makeDirectory(path.join(home, name)), path.join(home, name)))
      const settings: CodeIntelSettings = {
        diagnostics,
        servers: [{ language: 'typescript', command: [globalThis.process.execPath, wrapper], extensions: ['.ts'] }],
      }
      const pool = yield* makeServerPool({ fs, path, spawner, settings, scope: yield* Effect.scope })
      const start = (root: string) =>
        Effect.gen(function* () {
          const servers = yield* pool.serversFor(root)
          const server = servers.servers[0]
          if (server === undefined) return yield* Effect.die('no server resolved')
          yield* pool.clientFor({ root, server })
        })
      const readLog = () => Effect.map(fs.readFileString(log), parseLog)
      const stopped = (pid: number) =>
        Stream.concat(Stream.make(undefined), fs.watch(log)).pipe(
          Stream.mapEffect(readLog),
          Stream.takeUntil(current => current.stopped.includes(pid)),
          Stream.runDrain,
        )
      yield* use({ start, log: readLog, stopped, roots })
    }),
  ).pipe(Effect.provide(NodeServices.layer), Effect.orDie)

describe('language server pool', () => {
  it.live('keeps at most maxServers servers alive, stopping the least recently used one', () =>
    withPool({ maxServers: 2 }, ({ start, log, stopped, roots }) =>
      Effect.gen(function* () {
        const [a = '', b = '', c = ''] = roots
        yield* start(a)
        yield* start(b)
        yield* start(a)
        yield* start(c)
        const [first = 0, second = 0, third = 0] = (yield* log()).started
        yield* stopped(second).pipe(Effect.timeout('5 seconds'))
        yield* start(a)
        const after = yield* log()

        assert.deepStrictEqual(after.started, [first, second, third], 'a was used after b, so its server is reused')
        assert.deepStrictEqual(after.stopped, [second])
      }),
    ),
  )

  it.live('serializes eviction before spawning when workspace roots race over maxServers, so two servers never overlap', () =>
    withPool({ maxServers: 1 }, ({ start, log, roots }) =>
      Effect.gen(function* () {
        yield* Effect.all(
          roots.map(root => start(root)),
          { concurrency: 'unbounded' },
        )
        const { events } = yield* log()
        let active = 0
        for (const event of events) {
          if (event.kind === 'start') {
            active += 1
            assert.isAtMost(active, 1, 'a new server started before the previous one exited')
          } else {
            active -= 1
            assert.isAtLeast(active, 0, 'a stop arrived before its start')
          }
        }
        assert.strictEqual(active, 1, 'the last server stays alive')
        assert.lengthOf(
          events.filter(event => event.kind === 'start'),
          3,
        )
      }),
    ),
  )

  it.live('stops a server nobody used for idleTimeoutMs', () =>
    withPool({ idleTimeoutMs: 300 }, ({ start, log, stopped, roots }) =>
      Effect.gen(function* () {
        const [root = ''] = roots
        yield* start(root)
        const [pid = 0] = (yield* log()).started
        yield* stopped(pid).pipe(Effect.timeout('5 seconds'))
        yield* start(root)

        assert.lengthOf((yield* log()).started, 2, 'the next edit starts a fresh server')
      }),
    ),
  )
})
