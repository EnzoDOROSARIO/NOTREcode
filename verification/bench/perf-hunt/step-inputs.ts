import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Option, Schema, Stdio } from 'effect'
import { StepRecords } from '../../../plugins/runs/src/authoring.ts'

/**
 * What a run record's step inputs cost to hash. `stepInputs` hashes the tool definitions it sent on every step of a turn
 * (the array's hash plus one per tool). A real agent turn resolves hundreds of tools (`--tools`, 290 by default is what
 * a fully enabled installation offers) whose JSON Schemas are several KB each, and the kernel keeps the same spec
 * objects across the steps of the turn.
 *
 *   node verification/bench/perf-hunt/step-inputs.ts [steps] [tools]
 *
 * Prints the per-step cost of both paths: `raw` (the two recursive sweeps this bench replaced) and `cached`
 * (`StepRecords.toolFingerprints`, one pass per definition object). A bench, not a test: it never asserts on time.
 */

/** A tool spec whose parameters look like a real operation input: nested structs, optionals and a literal union. */
const spec = (index: number) => {
  const parameters = Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Json)(
      Schema.toJsonSchemaDocument(
        Schema.Struct({
          threadId: Schema.String,
          limit: Schema.optionalKey(Schema.Int),
          mode: Schema.Literals(['fast', 'careful']),
          filter: Schema.optionalKey(Schema.Struct({ include: Schema.Array(Schema.String), exclude: Schema.Array(Schema.String) })),
        }),
      ).schema,
    ),
    () => ({ type: 'object' }),
  )
  return { name: `tool_${index}`, description: `Does the ${index}th thing. `.repeat(6), parameters }
}

const raw = (tools: ReadonlyArray<{ readonly name: string }>) => ({
  fingerprint: StepRecords.fingerprint(tools),
  byName: Object.fromEntries(tools.map(tool => [tool.name, StepRecords.fingerprint(tool)])),
})

const main = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const steps = Number(args[0] ?? 200)
  const tools = Array.from({ length: Number(args[1] ?? 290) }, (_, index) => spec(index))
  const bytes = tools.reduce((total, tool) => total + JSON.stringify(tool).length, 0)

  // One pass each, alternated, best of both: a machine under load skews whichever runs during a spike.
  const rounds = Array.from({ length: 3 }, () => {
    const rawStart = performance.now()
    for (let step = 0; step < steps; step++) raw(tools)
    const rawUs = ((performance.now() - rawStart) * 1000) / steps
    const cachedStart = performance.now()
    for (let step = 0; step < steps; step++) StepRecords.toolFingerprints(tools)
    const cachedUs = ((performance.now() - cachedStart) * 1000) / steps
    return { rawUs, cachedUs }
  })
  const best = (pick: (round: { rawUs: number; cachedUs: number }) => number) => Math.round(Math.min(...rounds.map(pick)))
  const rawUs = best(round => round.rawUs)
  const cachedUs = best(round => round.cachedUs)
  const equal = JSON.stringify(raw(tools)) === JSON.stringify(StepRecords.toolFingerprints(tools))

  yield* Console.log(`${tools.length} tool definitions, ${Math.round(bytes / 1024)} KB of JSON, ${steps} steps, best of 3 alternated rounds`)
  yield* Console.log(`same hashes both paths: ${equal}`)
  yield* Console.log(`raw (per-step sweeps): ${rawUs} µs/step`)
  yield* Console.log(`cached (per definition): ${cachedUs} µs/step`)
  yield* Console.log(`saved: ${rawUs - cachedUs} µs/step (${Math.round((1 - cachedUs / Math.max(1, rawUs)) * 100)}%)`)
})

Effect.runPromise(main.pipe(Effect.provide(NodeServices.layer)))
