import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { expect } from 'vitest'

/**
 * The tool as a person runs it: one child per case, the same argument list a terminal would pass. The fixture profile
 * is fixed data, so nothing here measures this machine.
 */

const entry = new URL('../main.ts', import.meta.url).pathname
const fixture = new URL('./fixtures/tiny.cpuprofile', import.meta.url).pathname

const Attribution = Schema.Struct({
  totalMillis: Schema.Number,
  idleMillis: Schema.Number,
  owners: Schema.Array(Schema.Struct({ owner: Schema.String, selfMillis: Schema.Number, share: Schema.Number })),
  frames: Schema.Array(Schema.Struct({ frame: Schema.String, owner: Schema.String, selfMillis: Schema.Number })),
})

/** A child's exit code and both streams, so an error that prints its recovery path is asserted where a person sees it. */
const run = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(globalThis.process.execPath, [entry, ...args], { stdin: 'ignore' }))
      const [code, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.all))], { concurrency: 'unbounded' })

      return { code: Number(code), output }
    }),
  )

describe('cpu-attribution command', () => {
  it.effect('attributes a profile it is given, as JSON when asked', () =>
    Effect.gen(function* () {
      const result = yield* run(['--profile', fixture, '--top', '3', '--json'])
      expect(result.code).toBe(0)
      const attribution = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Attribution))(result.output)
      expect(attribution.totalMillis).toBe(5.3)
      expect(attribution.idleMillis).toBe(0.5)
      expect(attribution.owners[0]?.owner).toBe('@effect/sql')
      expect(attribution.frames).toHaveLength(3)
      // `/R` is this fixture's root, not this checkout's, so the frame keeps its absolute path.
      expect(attribution.frames[1]?.frame).toBe('/R/packages/kernel/src/kernel.ts:10 invoke')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('prints an owners table and the top frames when no --json is asked for', () =>
    Effect.gen(function* () {
      const result = yield* run(['--profile', fixture, '--top', '2'])
      expect(result.code).toBe(0)
      expect(result.output).toContain('— 5.3 ms sampled, 0.5 ms idle')
      expect(result.output).toContain('OWNER')
      expect(result.output).toContain('TOP FRAMES')
      expect(result.output).toContain('/R/packages/kernel/src/kernel.ts:10 invoke')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names the one command to run when it is given neither a profile nor a command', () =>
    Effect.gen(function* () {
      const result = yield* run([])
      expect(result.code).toBe(2)
      expect(result.output).toContain('Pass a profile (--profile <file.cpuprofile>) or a command after --')
      expect(result.output).toContain('node tooling/cpu-attribution/main.ts -- threads list')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
