import { assert, describe, it } from '@effect/vitest'
import { Cause, Console, Effect, Logger, Schema } from 'effect'
import { cliLogger } from '../src/log-line.ts'

class RelayFailure extends Schema.TaggedError<RelayFailure>()('RelayFailure', { message: Schema.String, hint: Schema.String }) {}

/** Everything the logger wrote, one entry per console call, through the Console a fiber reads. */
const written = <A, E>(effect: Effect.Effect<A, E>, options: { readonly verbose: boolean }) =>
  Effect.gen(function* () {
    const lines: Array<string> = []
    const capture = (...args: ReadonlyArray<unknown>) => void lines.push(args.map(String).join(' '))
    yield* effect.pipe(
      Effect.provideService(Logger.CurrentLoggers, new Set([cliLogger(options)])),
      Effect.provideService(Console.Console, { ...globalThis.console, log: capture, error: capture }),
    )

    return lines
  })

describe('a log record on a person’s terminal (golden rule 11)', () => {
  it.effect('is one line: the warning, what failed and its hint; no timestamp, fiber id or stack', () =>
    Effect.gen(function* () {
      const failed = new RelayFailure({ message: 'relay.url is not set', hint: 'Set one with `notre config set relay.url wss://…`.' })
      const lines = yield* written(Effect.logWarning('the relay connection stopped; restart notre serve', Cause.fail(failed)), { verbose: false })
      assert.deepStrictEqual(lines, [
        'warning: the relay connection stopped; restart notre serve (relay.url is not set. Set one with `notre config set relay.url wss://…`.)',
      ])
    }),
  )

  it.effect('names a defect by its message and drops its stack', () =>
    Effect.gen(function* () {
      const lines = yield* written(Effect.logError('the trigger supervisor stopped', Cause.die(new Error('socket hang up'))), { verbose: false })
      assert.deepStrictEqual(lines, ['error: the trigger supervisor stopped (socket hang up)'])
    }),
  )

  it.effect('keeps the whole record, stack included, under --verbose', () =>
    Effect.gen(function* () {
      const lines = yield* written(Effect.logWarning('the relay connection stopped', Cause.die(new Error('boom'))), { verbose: true })
      assert.match(lines.join('\n'), /WARN \(#\d+\)/u)
      assert.match(lines.join('\n'), /\bat /u)
    }),
  )
})
