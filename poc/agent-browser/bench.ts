/**
 * The chunk-1 spike: which engine a per-thread agent browser should use on this worker.
 *
 *   mao serve --port 7395 &            # a scratch home; the logged-out shell is the same page for every engine
 *   taskset -c 12-15 node poc/agent-browser/bench.ts
 *
 * Every engine is measured against the same served maocode page, one after another, and the run ends with one JSON
 * line per engine and the Markdown table the README quotes. `E_BROWSER_URL` moves the page, `E_BROWSER_ONLY`
 * (comma separated) reruns one engine.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Console, Config, Effect, FileSystem, Scope, Stream } from 'effect'
import { measureAgentBrowser } from './bench/agent-browser-engine.ts'
import { measureLightpanda } from './bench/lightpanda-engine.ts'
import { measurePlaywright, type EngineInput } from './bench/playwright-engine.ts'
import { machineState, type EngineResult } from './bench/result.ts'

const engines: ReadonlyArray<{
  readonly name: string
  readonly measure: (input: EngineInput) => Effect.Effect<EngineResult, unknown, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Scope.Scope>
}> = [
  { name: 'playwright', measure: (input: EngineInput) => measurePlaywright(input) },
  { name: 'lightpanda', measure: (input: EngineInput) => measureLightpanda(input) },
  { name: 'agent-browser', measure: (input: EngineInput) => measureAgentBrowser(input) },
]

/** A fresh one-use link per engine: the code works once, and signing in is setup rather than a measured step. */
const loginLink = (base: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make('node', ['apps/cli/src/main.ts', 'web', 'login'], {
        cwd: '/home/emi/wt/e-browser',
        env: { MAOCODE_HOME: '/tmp/e-browser-home' },
        extendEnv: true,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    const stdout = yield* Stream.mkString(Stream.decodeText(child.stdout))
    yield* child.exitCode.pipe(Effect.timeout('60 seconds'), Effect.ignore)
    const code = /#login=(\S+)/u.exec(stdout)?.[1]
    if (code === undefined) return yield* Effect.die(new Error('`mao web login` printed no link'))
    return `${base}#login=${code}`
  })

const cell = (value: number | boolean | string | null) => (value === null ? 'n/a' : typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value))

const table = (results: ReadonlyArray<EngineResult>) => {
  const header = [
    '| engine | launch ms | idle RSS MB | page RSS MB | DOM B | ARIA B / nodes | console | net | shot B | act ms | blocked ext | allowed page | left behind |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|',
  ].join('\n')
  const rows = results.map(
    result =>
      `| ${[
        result.engine,
        cell(result.launchMs),
        cell(result.idleRssMb),
        cell(result.pageRssMb),
        cell(result.domBytes),
        result.ariaBytes === null ? 'n/a' : `${result.ariaBytes} / ${cell(result.ariaNodes)}`,
        cell(result.consoleEntries),
        cell(result.networkRequests),
        cell(result.screenshotBytes),
        cell(result.actMs),
        cell(result.blockedExternal),
        cell(result.allowedDevServer),
        cell(result.leftoverPids),
      ].join(' | ')} |`,
  )
  return [header, ...rows].join('\n')
}

const program = Effect.gen(function* () {
  const url = yield* Config.String('E_BROWSER_URL').pipe(Config.withDefault('http://127.0.0.1:7395/'))
  const only = yield* Config.String('E_BROWSER_ONLY').pipe(Config.withDefault(''))
  const selected = only.length === 0 ? engines : engines.filter(engine => only.split(',').includes(engine.name))
  const origin = new URL(url).origin
  const before = yield* machineState
  yield* Console.log(`# ${url} · load ${before.load} · ${before.memory} · engines ${selected.map(engine => engine.name).join(', ')}`)
  const results: Array<EngineResult> = []
  for (const engine of selected) {
    const loginUrl = yield* loginLink(url)
    const measured = yield* engine.measure({ url, origin, loginUrl }).pipe(
      Effect.catch(error =>
        Effect.gen(function* () {
          yield* Console.error(`${engine.name} failed: ${String(error).split('\n')[0]}`)
          return undefined
        }),
      ),
    )
    if (measured !== undefined) {
      results.push(measured)
      yield* Console.log(JSON.stringify(measured))
    }
    yield* Effect.sleep('2 seconds')
  }
  if (results.length > 0) yield* Console.log(table(results))
  yield* Console.log(`# load after ${(yield* machineState).load}`)
})

Effect.runPromise(
  Effect.scoped(program).pipe(
    Effect.provide(NodeServices.layer),
    Effect.catchCause(cause =>
      Effect.sync(() => {
        console.error(cause)
        process.exitCode = 1
      }),
    ),
  ),
).catch(error => {
  console.error(error)
  process.exit(1)
})
