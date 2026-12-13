import { assert, describe, it } from '@effect/vitest'
import { Context, Effect, Layer, Logger } from 'effect'
import { Notices, raiseNotice } from '../src/notices.ts'

const notice = { id: 'fixture:untrusted', line: 'fixture triggers are not loaded. Run `notre trust` to load them; this shows once.' }

/** Every record the effect logs, in the shape a logger writes them. */
const recordsOf = () => {
  const records: Array<string> = []
  const logger = Logger.make(options => {
    records.push(String(options.message))
  })
  return { records, capturing: <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger]))) }
}

describe('raising a notice', () => {
  it.effect('hands the notice to the channel this process provides', () =>
    Effect.gen(function* () {
      const raised: Array<string> = []
      const channel = Layer.succeed(Notices, { raise: each => Effect.sync(() => raised.push(each.line)) })
      const log = recordsOf()
      yield* log.capturing(raiseNotice(notice).pipe(Effect.provide(channel)))
      assert.deepStrictEqual(raised, [notice.line])
      assert.deepStrictEqual(log.records, [], 'a channel that takes the notice adds no record')
    }),
  )

  it.effect('logs the same line when the runtime has no channel, so a daemon loses nothing', () =>
    Effect.gen(function* () {
      const log = recordsOf()
      yield* log.capturing(
        Effect.gen(function* () {
          const context = yield* Effect.context<never>()
          assert.strictEqual(Context.getOption(context, Notices)._tag, 'None', 'nothing provides a channel here')
          yield* Effect.logWarning('the line before it')
          yield* raiseNotice(notice)
        }),
      )
      // The control line proves the collector works, so the notice assertion cannot pass by silence.
      assert.deepStrictEqual(log.records, ['the line before it', notice.line])
    }),
  )
})
