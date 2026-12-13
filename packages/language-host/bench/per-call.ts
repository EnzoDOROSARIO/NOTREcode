// Per-call cost of a plugin operation served in-process (TypeScript), over stdio (Python, Go), as WASM (Extism, main
// thread and worker) and as Lua (wasmoon). Same kernel, sequential encoded calls after a warm-up.
// Run: node packages/language-host/bench/per-call.ts [calls] — GO_BINARY=/path/to/go adds the Go example.
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Clock, Config, Effect, FileSystem, Layer, Option, Path, Schema, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type LanguagePluginSpec, makeLanguageHost } from '../src/index.ts'

const warmup = 200
const noGrant = { read: [], write: [], childProcess: false, net: false, secrets: [], operations: ['demo.name'] }

const shout = defineOperation({
  id: 'native.shout',
  kind: 'query',
  description: 'Upper-cases a text in-process.',
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ text: Schema.String }),
})
const demoName = defineOperation({ id: 'demo.name', kind: 'query', description: 'A name.', input: Schema.Struct({}), output: Schema.String })
const native = definePlugin({
  id: 'native',
  version: '1.0.0',
  operations: [shout, demoName, toolsExposed],
  setup: Effect.succeed([
    contribute(shout).impl({ name: 'native', run: input => Effect.succeed({ text: input.text.toUpperCase() }) }),
    contribute(demoName).impl({ name: 'ada', run: () => Effect.succeed('Ada') }),
    contribute(toolsExposed).impl({ name: 'base', run: () => Effect.succeed([]) }),
  ]),
})

const measure = <I>(calls: number, kernel: KernelShape, operation: string, input: I) =>
  Effect.gen(function* () {
    for (let index = 0; index < warmup; index++) yield* kernel.invokeEncoded(operation, input)
    const start = yield* Clock.currentTimeNanos
    for (let index = 0; index < calls; index++) yield* kernel.invokeEncoded(operation, input)
    const elapsed = (yield* Clock.currentTimeNanos) - start

    return Number(elapsed / BigInt(calls)) / 1000
  })

const program = Effect.gen(function* () {
  const calls = Number((yield* (yield* Stdio.Stdio).args)[0] ?? 2000)
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const examples = yield* path.fromFileUrl(new URL('../examples', import.meta.url))
  const spec = (id: string, kind: LanguagePluginSpec['kind'], directory: string, entry: ReadonlyArray<string>): LanguagePluginSpec => ({
    id,
    version: '1.0.0',
    kind,
    root: path.join(examples, directory),
    entry,
    grant: noGrant,
  })
  const main = yield* makeLanguageHost()
  const worker = yield* makeLanguageHost({ wasm: { thread: 'worker' } })
  const plugins = [
    main.plugin(spec('text-tools', 'stdio', 'python', ['python3', 'text_tools.py'])),
    main.plugin(spec('wasm-text', 'wasm', 'wasm', ['text.wasm'])),
    main.plugin(spec('lua-tags', 'lua', 'lua', ['tags.lua'])),
  ]
  const goBinary = Option.getOrUndefined(yield* Config.option(Config.String('GO_BINARY')))
  const rows: Array<readonly [string, number]> = []
  if (goBinary !== undefined) {
    const out = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-bench-go-' })
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    yield* spawner.exitCode(
      ChildProcess.make(goBinary, ['build', '-o', path.join(out, 'hash-tools'), '.'], { cwd: path.join(examples, 'go'), extendEnv: true }),
    )
    plugins.push(main.plugin({ ...spec('hash-tools', 'stdio', 'go', ['./hash-tools']), root: out }))
  }
  const kernel = yield* makeKernel([native, ...plugins])
  rows.push(['in-process TypeScript impl (native.shout)', yield* measure(calls, kernel, 'native.shout', { text: 'hello' })])
  rows.push(['stdio Python impl (text.wordcount)', yield* measure(calls, kernel, 'text.wordcount', { text: 'hello' })])
  if (goBinary !== undefined) rows.push(['stdio Go impl (hash.sha256)', yield* measure(calls, kernel, 'hash.sha256', { text: 'hello' })])
  rows.push(['WASM main thread impl (text.shout)', yield* measure(calls, kernel, 'text.shout', { text: 'hello' })])
  rows.push(['WASM main thread + kernel callback (wasm.whoami)', yield* measure(calls, kernel, 'wasm.whoami', {})])
  rows.push(['Lua impl (tags.normalize)', yield* measure(calls, kernel, 'tags.normalize', { tags: ['B', 'a'] })])
  rows.push(['Lua impl + kernel callback (tags.owner)', yield* measure(calls, kernel, 'tags.owner', {})])
  yield* kernel.reload([native, worker.plugin(spec('wasm-text', 'wasm', 'wasm', ['text.wasm']))])
  rows.push(['WASM worker thread impl (text.shout)', yield* measure(calls, kernel, 'text.shout', { text: 'hello' })])
  rows.push(['WASM worker thread + kernel callback (wasm.whoami)', yield* measure(calls, kernel, 'wasm.whoami', {})])
  for (const [name, micros] of rows) yield* Effect.log(`${name.padEnd(52)} ${micros.toFixed(1).padStart(8)} µs/call`)
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
