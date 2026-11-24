import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, PlatformError, Sink, Stdio } from 'effect'
import { Output, stdioOutput } from '../src/output.ts'

const failingStdout = (cause: unknown) =>
  Stdio.layerTest({
    stdout: () => Sink.fail(PlatformError.systemError({ _tag: 'Unknown', module: 'Stdio', method: 'stdout', cause })),
  })

const writeLine = (cause: unknown) =>
  Effect.exit(Effect.flatMap(Output, out => out.line('row')).pipe(Effect.provide(stdioOutput), Effect.provide(failingStdout(cause))))

describe('stdio output', () => {
  it.effect('a closed reader (EPIPE) ends the command quietly, as an interruption, not a defect with a stack trace', () =>
    Effect.gen(function* () {
      // Dogfooding (plans/21-dogfood.md): `mao backlog get <id> | head -3` printed "error: PlatformError: Unknown: Stdio.stdout".
      const exit = yield* writeLine(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
    }),
  )

  it.effect('any other write failure stays a defect', () =>
    Effect.gen(function* () {
      const exit = yield* writeLine(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
    }),
  )
})
