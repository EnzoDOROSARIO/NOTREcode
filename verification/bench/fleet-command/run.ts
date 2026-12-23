/**
 * What one unit test file costs on the fleet, from the command to its first output and to its verdict, beside the same
 * file here, and what a call to each host costs on a new and on the kept ssh connection.
 *
 *   node verification/bench/fleet-command/run.ts [--file <unit test>] [--runs 3] [--seconds 60] [--local]
 *
 * | series | what it runs |
 * | --- | --- |
 * | `connect-new` | `ssh <host> true` with a connection of its own, per host |
 * | `connect-kept` | the same through the connection the queue's client keeps |
 * | `fleet` | `test:remote -- run unit --fresh <file>`: `--fresh`, because the same tree would only read its last answer |
 * | `local` | the same file in Vitest here; only with `--local`, because it loads this machine |
 *
 * No sample starts after `--seconds`. One JSON line per sample, then one summary per series. A bench, not a test: it never
 * asserts on time, and a red or missing answer is reported as its exit code.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path, Ref, Schema, Stdio, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { configuredWorkers } from '../../../tooling/test-remote/configured.ts'
import { sshArgs } from '../../../tooling/test-remote/connection.ts'

class BenchFailed extends Schema.TaggedError<BenchFailed>()('FleetCommandBenchFailed', { message: Schema.String, hint: Schema.String }) {}

const now = Effect.sync(() => performance.now())

const median = (values: ReadonlyArray<number>): number => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)

  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? 0)
}

/** One command: when its first byte came on either stream, when it ended, and what it said about its phases. */
const timed = Effect.fn('bench command')(function* (binary: string, args: ReadonlyArray<string>, cwd: string) {
  const started = yield* now
  const first = yield* Ref.make<number | undefined>(undefined)
  const child = yield* ChildProcess.make(binary, [...args], { cwd, extendEnv: true, stdin: 'ignore' })
  const read = (stream: typeof child.stdout) =>
    stream.pipe(
      Stream.tap(() => Effect.flatMap(now, at => Ref.update(first, seen => seen ?? at - started))),
      Stream.decodeText,
      Stream.mkString,
    )
  const [, stderr, exitCode] = yield* Effect.all([read(child.stdout), read(child.stderr), child.exitCode], { concurrency: 'unbounded' })
  const firstMs = yield* Ref.get(first)

  return {
    exit: Number(exitCode),
    firstMs: firstMs === undefined ? undefined : Math.round(firstMs),
    ms: Math.round((yield* now) - started),
    phases: stderr.split('\n').filter(line => / queued .* sync .* tests |\] \d+ changed paths; /u.test(line)),
  }
}, Effect.scoped)

/** The connection options without the shared one: what every call paid before it. */
const ownConnection = (args: ReadonlyArray<string>) => ['-o', 'ControlPath=none', ...args]

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../../..')
  const args = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '--')
  if (args.includes('--help'))
    return yield* Console.log('usage: node verification/bench/fleet-command/run.ts [--file <unit test>] [--runs 3] [--seconds 60] [--local]')
  const value = (name: string, fallback: string) => {
    const at = args.indexOf(`--${name}`)
    return at === -1 ? fallback : (args[at + 1] ?? fallback)
  }
  const file = value('file', 'tooling/test-remote/test/worker.test.ts')
  const runs = Number(value('runs', '3'))
  const limitMs = Number(value('seconds', '60')) * 1000
  const { parsed } = yield* configuredWorkers(root)
  if (parsed._tag !== 'Workers') return yield* new BenchFailed({ message: parsed.message, hint: parsed.hint })
  const began = yield* now
  const measure = Effect.fn('bench series')(function* (series: string, count: number, binary: string, words: ReadonlyArray<string>) {
    const samples: Array<{ readonly firstMs: number | undefined; readonly ms: number }> = []
    for (let run = 0; run < count && (yield* now) - began < limitMs; run += 1) {
      const sample = yield* timed(binary, words, root)
      yield* Console.log(JSON.stringify({ series, run, ...sample }))
      if (sample.exit === 0) samples.push(sample)
    }

    return {
      series,
      samples: samples.length,
      firstMs: samples.length === 0 ? undefined : median(samples.map(sample => sample.firstMs ?? sample.ms)),
      ms: samples.length === 0 ? undefined : median(samples.map(sample => sample.ms)),
    }
  })
  const connections = yield* Effect.forEach(
    parsed.workers,
    worker => {
      const call = sshArgs(worker.sshTarget, 'true', 10)
      return Effect.gen(function* () {
        const own = yield* measure(`connect-new ${worker.workerId}`, runs, 'ssh', ownConnection(call))
        // The first one may have to open it.
        yield* Effect.ignore(timed('ssh', call, root))

        return [own, yield* measure(`connect-kept ${worker.workerId}`, runs, 'ssh', call)]
      })
    },
    { concurrency: 'unbounded' },
  )
  const fleet = yield* measure('fleet', runs, 'node', ['tooling/test-remote/main.ts', 'run', 'unit', '--fresh', file])
  const local = args.includes('--local') ? [yield* measure('local', runs, 'node', ['node_modules/vitest/vitest.mjs', 'run', '--project', 'unit', file])] : []
  for (const summary of [...connections.flat(), fleet, ...local]) yield* Console.log(JSON.stringify({ summary }))
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
