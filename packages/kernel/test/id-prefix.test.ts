import { assert, describe, it } from '@effect/vitest'
import { Effect, Tracer } from 'effect'
import { minIdPrefix, resolveIdPrefix } from '../src/id-prefix.ts'

const [first, second, third] = ['aaaaaaaa-1111-4111-8111-111111111111', 'aaaaaaaa-2222-4222-8222-222222222222', 'bbbbbbbb-3333-4333-8333-333333333333'] as const
const ids = [first, second, third] as const

/** A store stand-in: the real queries slice by the same range the plugins use. */
const candidates =
  (stored: ReadonlyArray<string>) =>
  (prefix: string): Effect.Effect<ReadonlyArray<string>> =>
    Effect.succeed(stored.filter(id => id >= prefix && id < `${prefix}\uffff`))

describe('resolveIdPrefix', () => {
  // Half the spans of a page's `runs.list` reads were this one, 0.03 ms each (the owner's server, 2026-12-24).
  it.effect('opens no span of its own', () =>
    Effect.gen(function* () {
      const opened: Array<string> = []
      const tracer = Tracer.make({
        span: options => {
          opened.push(options.name)
          return new Tracer.NativeSpan(options)
        },
      })
      yield* resolveIdPrefix({ raw: first, candidates: candidates(ids) }).pipe(Effect.withTracer(tracer))
      assert.deepStrictEqual(opened, [])
    }),
  )

  it.effect('takes any unique prefix of at least the printed length', () =>
    Effect.gen(function* () {
      const resolution = yield* resolveIdPrefix({ raw: ' bbbbbbbb ', candidates: candidates(ids) })
      assert.deepStrictEqual(resolution, { _tag: 'Found', id: third })
    }),
  )

  it.effect('takes the full id', () =>
    Effect.gen(function* () {
      const resolution = yield* resolveIdPrefix({ raw: first, candidates: candidates(ids) })
      assert.deepStrictEqual(resolution, { _tag: 'Found', id: first })
    }),
  )

  it.effect('refuses a prefix shorter than the printed id, and names nothing', () =>
    Effect.gen(function* () {
      const resolution = yield* resolveIdPrefix({ raw: 'bbbb', candidates: candidates(ids) })
      assert.deepStrictEqual(resolution, { _tag: 'TooShort', prefix: 'bbbb' })
    }),
  )

  it.effect('refuses a shared prefix and lists every candidate in store order', () =>
    Effect.gen(function* () {
      const resolution = yield* resolveIdPrefix({ raw: first.slice(0, minIdPrefix), candidates: candidates(ids) })
      assert.deepStrictEqual(resolution, { _tag: 'Ambiguous', prefix: 'aaaaaaaa', candidates: [first, second] })
    }),
  )

  it.effect('reports an unknown prefix, and filters a looser query than the caller typed', () =>
    Effect.gen(function* () {
      const unknown = yield* resolveIdPrefix({ raw: 'deadbeef', candidates: candidates(ids) })
      assert.deepStrictEqual(unknown, { _tag: 'None', prefix: 'deadbeef' })
      const looser = (prefix: string) => Effect.succeed(ids.filter(id => id.toUpperCase().includes(prefix.toUpperCase())))
      const filtered = yield* resolveIdPrefix({ raw: 'AAAAAAAA', candidates: looser })
      assert.strictEqual(filtered._tag, 'None', 'a case-insensitive query does not widen what the caller typed')
    }),
  )
})

describe('resolveIdPrefix over a store that reaches one id twice', () => {
  it.effect('resolves one id its store matched twice instead of calling it ambiguous', () =>
    Effect.gen(function* () {
      const twice = candidates([first, first])
      assert.deepStrictEqual(yield* resolveIdPrefix({ raw: first.slice(0, minIdPrefix), candidates: twice }), {
        _tag: 'Found',
        id: first,
      })
      assert.deepStrictEqual(yield* resolveIdPrefix({ raw: first, candidates: twice }), { _tag: 'Found', id: first })
    }),
  )

  it.effect('still refuses distinct ids sharing a prefix once each, in store order', () =>
    Effect.gen(function* () {
      const joined = candidates([first, second, first])
      assert.deepStrictEqual(yield* resolveIdPrefix({ raw: first.slice(0, minIdPrefix), candidates: joined }), {
        _tag: 'Ambiguous',
        prefix: first.slice(0, minIdPrefix),
        candidates: [first, second],
      })
    }),
  )

  it.effect('takes the full id over an id that begins with it', () =>
    Effect.gen(function* () {
      const longer = `${first}0`
      const resolution = yield* resolveIdPrefix({ raw: first, candidates: candidates([longer, first]) })
      assert.deepStrictEqual(resolution, { _tag: 'Found', id: first })
    }),
  )

  it.effect('takes an exact id shorter than the floor, and still floors a shorter prefix', () =>
    Effect.gen(function* () {
      const short = ['abc', 'abcd'] as const
      assert.deepStrictEqual(yield* resolveIdPrefix({ raw: 'abc', candidates: candidates(short) }), {
        _tag: 'Found',
        id: 'abc',
      })
      assert.deepStrictEqual(yield* resolveIdPrefix({ raw: 'ab', candidates: candidates(short) }), {
        _tag: 'TooShort',
        prefix: 'ab',
      })
    }),
  )
})
