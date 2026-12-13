import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Schema } from 'effect'
import { toCast } from '../src/replay/cast.ts'
import { makeFramePainter, type TuiFrame } from '../src/replay/frames.ts'
import { Canvas, type Screen } from '../src/render/screen.ts'
import { replay } from './harness.ts'

/**
 * The `.cast` export of a tape: the TUI's own frames, written as an [asciicast v2](https://docs.asciinema.org/manual/asciicast/v2/)
 * file so a recording can be watched where `.notrereplay` has no player — a browser, an issue, a README. The export is data
 * in, data out: the frames the player draws (`frames.ts`) become a header and one event per frame, so nothing here needs a
 * kernel, a socket or a terminal, and the archive stays the playback source.
 *
 * The frames under test are drawn by the same painter the recorder and the player use, so "the cast shows what the session
 * drew" is a real comparison: the events joined and fed to a terminal interpreter end on the last frame's own cells.
 */

/** The geometry a default screen has here: one frame of a normal terminal. */
const size = { columns: 80, rows: 24 }

/** What a cast line holds: the header, then an output or a resize event (asciicast v2's `o` and `r`). */
const Header = Schema.Struct({
  version: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  title: Schema.optional(Schema.String),
})

const Output = Schema.Tuple([Schema.Number, Schema.Literal('o'), Schema.String])
const Resize = Schema.Tuple([Schema.Number, Schema.Literal('r'), Schema.String])
const Event = Schema.Union([Output, Resize])

const screenOf = (lines: ReadonlyArray<string>, geometry: { readonly columns: number; readonly rows: number }): Screen => {
  const screen = Canvas.create(geometry.columns, geometry.rows)
  lines.forEach((line, y) => Canvas.put(screen, 0, y, line))
  return screen
}

/** One frame to draw: its cells and, when the terminal was resized, its geometry. */
interface Draw {
  readonly lines: ReadonlyArray<string>
  readonly geometry?: { readonly columns: number; readonly rows: number }
}

/**
 * The frames a session drew, through one painter: each frame's bytes are the diff against the one before it, exactly as the
 * recorder wrote them, and a frame of another size is the full repaint `Paint.frame` makes of it.
 */
const draw = (frames: ReadonlyArray<Draw>): Effect.Effect<ReadonlyArray<TuiFrame>> =>
  Effect.gen(function* () {
    const painter = makeFramePainter({ depth: 'none' })
    const drawn: Array<TuiFrame> = []
    for (const frame of frames) {
      const geometry = frame.geometry ?? size
      drawn.push(yield* painter.paint({ screen: screenOf(frame.lines, geometry), cursor: null, hits: [], regions: [] }))
    }

    return drawn
  })

/** The cast a tape exports, or a failure: a tape of frames always has one, so `none` here is the test's own bug. */
const castOf = (options: Parameters<typeof toCast>[0]): string => Option.getOrThrow(toCast(options))

/** A cast's lines, decoded: the header first, then every event, in file order. */
const parse = (cast: string) => {
  const [head = '', ...rest] = cast.trimEnd().split('\n')
  return {
    header: Schema.decodeUnknownSync(Header)(JSON.parse(head)),
    events: rest.map(line => Schema.decodeUnknownSync(Event)(JSON.parse(line))),
  }
}

describe('a .notrereplay exported as an asciinema .cast', () => {
  it.effect('writes a v2 header and one output event per frame, in the recording’s order', () =>
    Effect.gen(function* () {
      const frames = yield* draw([{ lines: ['first frame'] }, { lines: ['first frame', 'second frame'] }])
      const cast = castOf({ frames, title: 'session.notrereplay' })
      const { header, events } = parse(cast)

      assert.strictEqual(header.version, 2)
      assert.strictEqual(header.width, size.columns)
      assert.strictEqual(header.height, size.rows)
      assert.strictEqual(header.title, 'session.notrereplay')

      // One event per frame, carrying the bytes the loop wrote: the cast is the stream a terminal received, not a redraw.
      assert.deepStrictEqual(
        events,
        frames.map((frame, index) => [index * 0.5, 'o', frame.bytes]),
      )
    }),
  )

  it.effect('a viewer that applies the events in order ends on the last frame’s own cells', () =>
    Effect.gen(function* () {
      const frames = yield* draw([{ lines: ['$ notre threads'] }, { lines: ['$ notre threads', 'index   thread'] }])
      const { events } = parse(castOf({ frames }))
      const output = events.map(([, , data]) => data).join('')
      assert.strictEqual(replay(output, size), frames[1]?.text)
    }),
  )

  it.effect('keeps the recording’s own offsets when it is given them, so a pause survives the export', () =>
    Effect.gen(function* () {
      const frames = yield* draw([{ lines: ['a'] }, { lines: ['a', 'b'] }])
      const { events } = parse(castOf({ frames, offsetsMillis: [0, 1_500] }))
      assert.deepStrictEqual(
        events.map(([time]) => time),
        [0, 1.5],
      )
    }),
  )

  it('a tape without a frame has no cast, because the header’s geometry is a frame’s', () => {
    assert.isTrue(Option.isNone(toCast({ frames: [] })))
  })

  it.effect('a frame drawn at another size becomes a resize event before its repaint', () =>
    Effect.gen(function* () {
      const frames = yield* draw([{ lines: ['wide'] }, { lines: ['narrow'], geometry: { columns: 40, rows: 12 } }])
      const { header, events } = parse(castOf({ frames }))
      // The header keeps the first frame's geometry; the resize is an event, so a viewer knows what the repaint assumes.
      assert.strictEqual(header.width, 80)
      assert.deepStrictEqual(
        events.map(([, type, data]) => [type, data]),
        [
          ['o', frames[0]?.bytes],
          ['r', '40x12'],
          ['o', frames[1]?.bytes],
        ],
      )
    }),
  )
})
