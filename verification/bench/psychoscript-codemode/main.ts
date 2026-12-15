// Code mode backends side by side: notrecode's `codemode.run` sandbox (a fresh `node --permission` child per program,
// `plugins/codemode/src/sandbox.ts`) against psychoscript (https://github.com/anomalyco/psychoscript, MIT), a bytecode
// interpreter that runs in the host process and reaches the outside only through host functions.
//
// psychoscript is not a dependency of this repository: install it in a scratch directory and pass its entry file.
//
//   mkdir -p .tmp/psychoscript-npm && cd .tmp/psychoscript-npm && echo '{"private":true}' > package.json \
//     && npm install --ignore-scripts psychoscript@0.12.0 && cd -
//   node verification/bench/psychoscript-codemode/main.ts [--runs 10] [--psychoscript .tmp/psychoscript-npm/node_modules/psychoscript/dist/index.js]
//
// Rows (milliseconds, median and min over --runs):
//   1. sandbox, `return 1`                  one notrecode child per program (spawn → done)
//   2. sandbox, 10 sequential api calls     the same, each call answered by the parent over stdio
//   3. psychoscript import + first run      in-process cold start: module load, Runtime.make, first 10-call program
//   4. psychoscript, `return 1`             warm runtime, per program
//   5. psychoscript, 10 sequential calls    warm runtime, per program, each call an async Host.fn
//   6. psychoscript in a fresh node         `node -e` that imports psychoscript and runs the 10-call program, so it
//                                           is comparable with row 2 when a process per program is still wanted
//
// This is a bench, not a test: it never asserts on time, and the numbers are the machine's.
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Clock, Effect, Layer, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { CallReply } from '../../../plugins/codemode/src/sandbox.ts'
import { defaultLimits, makeSandbox } from '../../../plugins/codemode/src/sandbox.ts'

const tenCalls = 'let sum = 0\nfor (let i = 0; i < 10; i++) {\n  const reply = await api.demo.echo({ i })\n  sum += reply.i\n}\nreturn sum'
const tenCallsPsycho = tenCalls.replaceAll('api.demo.echo', 'echo')

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

const summarise = (samples: ReadonlyArray<number>) => {
  const sorted = [...samples].sort((left, right) => left - right)
  return { median: sorted[Math.floor((sorted.length - 1) / 2)] ?? 0, min: sorted[0] ?? 0, max: sorted.at(-1) ?? 0 }
}

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeNanos
    const value = yield* effect

    return { value, ms: Number((yield* Clock.currentTimeNanos) - started) / 1e6 }
  })

type Json = typeof Schema.Json.Type

interface PsychoResult {
  readonly ok: boolean
  readonly value?: Json
}
/** psychoscript's opaque host-function value: only ever handed back to `Runtime.make`. */
interface PsychoHostFn {
  readonly kind?: string
}
interface PsychoRuntime {
  readonly execute: (code: string) => Promise<PsychoResult>
}
interface PsychoModule {
  readonly Host: { readonly fn: (body: (args: ReadonlyArray<Json>) => Json, options: { readonly type: 'async' }) => PsychoHostFn }
  readonly Runtime: { readonly make: (options: { readonly globals: () => { readonly echo: PsychoHostFn } }) => PsychoRuntime }
}

const childScript = [
  'const { Host, Runtime } = await import(process.argv[1])',
  "const runtime = Runtime.make({ globals: () => ({ echo: Host.fn(([input]) => input, { type: 'async' }) }) })",
  'const result = await runtime.execute(process.argv[2])',
  'process.stdout.write(JSON.stringify(result))',
].join('\n')

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const runs = Math.max(1, Number(flag(args, '--runs') ?? 10) || 10)
  const path = yield* Path.Path
  const psychoPath = path.resolve(flag(args, '--psychoscript') ?? '.tmp/psychoscript-npm/node_modules/psychoscript/dist/index.js')
  const host = yield* Host
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const sandbox = yield* makeSandbox()
  const echo = (_operationId: string, input: Json) => Effect.succeed<CallReply>({ ok: true, value: input })

  const sandboxRun = (code: string, operations: ReadonlyArray<string>) =>
    timed(sandbox.execute({ code, operations, limits: defaultLimits, call: echo })).pipe(
      Effect.flatMap(({ value, ms }) => (value.ok ? Effect.succeed(ms) : Effect.fail(new Error(JSON.stringify(value.error))))),
    )

  const imported = yield* timed(Effect.promise((): Promise<PsychoModule> => import(psychoPath)))
  const psycho = imported.value
  const makeRuntime = () => psycho.Runtime.make({ globals: () => ({ echo: psycho.Host.fn(([input]) => input ?? null, { type: 'async' }) }) })
  const psychoRun = (runtime: PsychoRuntime, code: string) =>
    timed(Effect.promise(() => runtime.execute(code))).pipe(
      Effect.flatMap(({ value, ms }) => (value.ok ? Effect.succeed(ms) : Effect.fail(new Error(JSON.stringify(value))))),
    )
  const firstRuntime = yield* timed(Effect.sync(makeRuntime))
  const firstRun = yield* psychoRun(firstRuntime.value, tenCallsPsycho)
  const coldInProcess = imported.ms + firstRuntime.ms + firstRun

  const freshNode = timed(
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(host.execPath, ['--input-type=module', '-e', childScript, psychoPath, tenCallsPsycho], { env: {}, extendEnv: false }),
        )
        const out = yield* Stream.mkString(Stream.decodeText(handle.stdout))
        yield* handle.exitCode
        if (!out.includes('"ok":true')) return yield* Effect.fail(new Error(`fresh node run failed: ${out}`))
      }),
    ),
  ).pipe(Effect.map(({ ms }) => ms))

  // One warmup of each process-based row, so the runner and psychoscript are in the page cache.
  yield* sandboxRun('return 1', [])
  yield* freshNode

  const warm = makeRuntime()
  const rows = [
    { name: 'sandbox, return 1', run: sandboxRun('return 1', []), samples: new Array<number>() },
    { name: 'sandbox, 10 sequential api calls', run: sandboxRun(tenCalls, ['demo.echo']), samples: new Array<number>() },
    { name: 'psychoscript warm, return 1', run: psychoRun(warm, 'return 1'), samples: new Array<number>() },
    { name: 'psychoscript warm, 10 sequential calls', run: psychoRun(warm, tenCallsPsycho), samples: new Array<number>() },
    { name: 'psychoscript in a fresh node, 10 calls', run: freshNode, samples: new Array<number>() },
  ]
  for (let index = 0; index < runs; index++) for (const row of rows) row.samples.push(yield* row.run)

  yield* Effect.log(`${host.platform}/${host.arch}, Node ${host.nodeVersion ?? 'unknown'}, ${runs} runs per row`)
  yield* Effect.log(
    `psychoscript import + first run (in-process cold)  ${coldInProcess.toFixed(1)} ms  (import ${imported.ms.toFixed(1)}, make ${firstRuntime.ms.toFixed(2)}, first 10-call run ${firstRun.toFixed(1)})`,
  )
  for (const row of rows) {
    const summary = summarise(row.samples)
    yield* Effect.log(`${row.name.padEnd(42)} median ${summary.median.toFixed(2)} ms   min ${summary.min.toFixed(2)}   max ${summary.max.toFixed(2)}`)
  }
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
