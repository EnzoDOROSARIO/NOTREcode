import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * How long each slim CLI build takes to answer and what it holds as it exits, beside the full build (composability P10).
 * `tooling/composition/test/slim-distribution.system.test.ts` keeps the claims a busy machine cannot move: what a bundle
 * ships and which of its files a start loads.
 *
 * `node verification/bench/slim-distribution/measure.ts [--runs 9] [--surfaces core,minimal-distribution]`
 */

const commands = [['--version'], ['--help']] as const

/**
 * Printed by the child as it exits: its resident set then. Not `resourceUsage().maxRSS`: Linux carries that peak across
 * exec, so every child would report this script's own.
 */
const exitRss = `data:text/javascript,process.on('exit',()=>process.stderr.write('\\nexit-rss\\t'+Math.round(process.memoryUsage.rss()/1024)+'\\n'))`

class BenchFailure extends Schema.TaggedError<BenchFailure>()('BenchFailure', { message: Schema.String }) {}

const node = Effect.fn('slim distribution child')(function* (args: ReadonlyArray<string>, cwd: string, env: Record<string, string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const started = yield* Clock.currentTimeMillis
  const child = yield* spawner.spawn(ChildProcess.make('node', [...args], { cwd, env, extendEnv: true, stdin: 'ignore' }))
  const [, stderr, exitCode] = yield* Effect.all([Stream.runDrain(child.stdout), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode], {
    concurrency: 'unbounded',
  })
  const wallMs = (yield* Clock.currentTimeMillis) - started
  if (Number(exitCode) !== 0) return yield* new BenchFailure({ message: `node ${args.join(' ')} left with ${exitCode}: ${stderr}` })

  return { wallMs, rssKiB: Number(/exit-rss\t(\d+)/u.exec(stderr)?.[1] ?? Number.NaN) }
}, Effect.scoped)

/** `median (lowest to highest)`. */
const spread = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((left, right) => left - right)
  return `${sorted[Math.floor(sorted.length / 2)]} (${sorted[0]} to ${sorted.at(-1)})`
}

const main = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const valueOf = (flag: string, otherwise: string) => {
    const at = argv.indexOf(flag)
    return at === -1 ? otherwise : (argv[at + 1] ?? otherwise)
  }
  const runs = Number(valueOf('--runs', '9'))
  const surfaces = valueOf('--surfaces', 'core,minimal-distribution').split(',')
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-slim-distribution-bench-' })
  const cwd = path.join(scratch, 'cwd')
  yield* fs.makeDirectory(cwd)
  const build = (name: string, profile: ReadonlyArray<string>) =>
    node([path.join(root, 'apps/cli/build.ts'), '--no-binaries', '--no-web', ...profile, '--out-dir', path.join(scratch, name)], root, {})
  const start = (name: string, args: ReadonlyArray<string>) =>
    node(['--import', exitRss, path.join(scratch, name, 'notre.mjs'), ...args], cwd, {
      NOTRECODE_HOME: path.join(scratch, `home-${name}`),
      NOTRECODE_PROJECT: cwd,
      NOTRECODE_LKG_ID: '',
      NO_COLOR: '1',
    })

  yield* build('full', [])
  yield* Console.log('| command | build | wall ms, median (range) | resident KiB at exit, median (range) |\n| --- | --- | --- | --- |')
  for (const surface of surfaces) {
    yield* build(surface, ['--profile', surface])
    for (const args of commands) {
      // One run of each in turn: a machine that gets busier during the pass moves both by the same amount.
      const pairs = yield* Effect.forEach(Array.from({ length: runs }), () => Effect.all({ slim: start(surface, args), full: start('full', args) }))
      for (const [name, samples] of [
        [surface, pairs.map(pair => pair.slim)],
        ['full', pairs.map(pair => pair.full)],
      ] as const)
        yield* Console.log(
          `| \`${args.join(' ')}\` | ${name} | ${spread(samples.map(sample => sample.wallMs))} | ${spread(samples.map(sample => sample.rssKiB))} |`,
        )
    }
  }
})

await Effect.runPromise(main.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
