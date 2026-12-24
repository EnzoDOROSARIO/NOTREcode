import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Console, Effect, FileSystem, Layer, Path, Schema, Stdio } from 'effect'
import { activity, runKind, runsPlugin, runsStart, StepRecords } from '../src/index.ts'

const { fingerprint } = StepRecords

/**
 * What run records cost per step. A run of `steps` activities, each recording what an agent model step records: hashes
 * of a ~40 KB prompt (system text, 60 messages) and 30 tool definitions, plus the SQLite row. Measured with records on
 * and off (`runs.records: false`); the difference is the cost of recording, per step.
 *
 *   node plugins/runs/bench/records.ts [steps]
 */
const prompt = {
  system: 'You are a careful coding agent. '.repeat(400),
  messages: Array.from({ length: 60 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', content: `message ${index} `.repeat(40) })),
  tools: Array.from({ length: 30 }, (_, index) => ({
    name: `tool_${index}`,
    description: `Does thing ${index}. `.repeat(10),
    parameters: { type: 'object', properties: { path: { type: 'string' }, count: { type: 'integer' } }, required: ['path'] },
  })),
}

const benchPlugin = definePlugin({
  id: 'bench-steps',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'bench.steps',
      description: 'N activities, each recording like an agent model step.',
      input: Schema.Struct({ steps: Schema.Int }),
      output: Schema.Struct({ steps: Schema.Int }),
      run: input =>
        Effect.gen(function* () {
          for (let step = 1; step <= input.steps; step++) {
            const name = `step:${step}:model`
            yield* activity(
              name,
              Effect.gen(function* () {
                if (yield* StepRecords.recording)
                  yield* StepRecords.record(name, {
                    system: { hash: fingerprint(prompt.system) },
                    messages: fingerprint(prompt.messages),
                    tools: { fingerprint: fingerprint(prompt.tools), byName: Object.fromEntries(prompt.tools.map(tool => [tool.name, fingerprint(tool)])) },
                  })

                return { step }
              }),
              { output: Schema.Struct({ step: Schema.Int }) },
            )
          }

          return { steps: input.steps }
        }),
    }),
  ),
})

const measure = (options: { readonly records: boolean; readonly steps: number; readonly db: string; readonly runs: number }) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(SqlitePlatform.node({ filename: options.db }))
    const kernel = yield* makeKernel([runsPlugin({ records: options.records }), benchPlugin]).pipe(Effect.provideContext(services))
    yield* kernel.invoke(runsStart, { kind: 'bench.steps', input: { steps: 20 } })
    const start = performance.now()
    for (let index = 0; index < options.runs; index++) yield* kernel.invoke(runsStart, { kind: 'bench.steps', input: { steps: options.steps } })

    const elapsed = performance.now() - start
    return { records: options.records, usPerStep: Math.round((elapsed * 1000) / (options.steps * options.runs)) }
  }).pipe(Effect.scoped)

const program = Effect.gen(function* () {
  const steps = Number((yield* (yield* Stdio.Stdio).args)[0] ?? 200)
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-runs-bench-' })
  const hashOnly = performance.now()
  for (let index = 0; index < steps; index++) fingerprint(prompt)
  const hashMicros = Math.round(((performance.now() - hashOnly) * 1000) / steps)
  // Alternated rounds, best of each: a loaded machine skews whichever mode runs during a spike.
  const rounds: Array<{ readonly records: boolean; readonly usPerStep: number }> = []
  for (let round = 0; round < 3; round++) {
    rounds.push(yield* measure({ records: false, steps, db: path.join(dir, `off-${round}.sqlite`), runs: 3 }))
    rounds.push(yield* measure({ records: true, steps, db: path.join(dir, `on-${round}.sqlite`), runs: 3 }))
  }
  const best = (records: boolean) => Math.min(...rounds.filter(entry => entry.records === records).map(entry => entry.usPerStep))
  const off = { usPerStep: best(false) }
  const on = { usPerStep: best(true) }
  yield* Console.log(`steps per run: ${steps} (3 runs per round, best of 3 alternated rounds)`)
  yield* Console.log(`fingerprint of one ~40 KB prompt: ${hashMicros} µs`)
  yield* Console.log(`records off: ${off.usPerStep} µs/step`)
  yield* Console.log(`records on:  ${on.usPerStep} µs/step (+${on.usPerStep - off.usPerStep} µs/step)`)
}).pipe(Effect.scoped)

program.pipe(Effect.provide(NodeServices.layer), Effect.runPromise)
