import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { runsStart, runsTimeline } from '../src/index.ts'
import { platform, restart, scratch } from './fixtures.ts'

/** A long agent turn is hundreds of activities; the journal read the timeline does is capped at 10 000 events. */
const steps = 500

describe('runs.timeline on a long turn', () => {
  it.live(
    'a 500-activity run reads back every activity, in order, none dropped or reordered',
    () =>
      Effect.gen(function* () {
        const { db, file } = yield* scratch
        yield* restart({
          db,
          use: session =>
            Effect.gen(function* () {
              const lines = Array.from({ length: steps }, (_, index) => `line ${index}`)
              const started = yield* session.kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines }, runId: 'long-1' })
              assert.strictEqual(started.state, 'completed')

              const timeline = yield* session.kernel.invoke(runsTimeline, { runId: 'long-1' })
              const activities = timeline.entries.filter(entry => entry.kind === 'activity')
              assert.strictEqual(activities.length, steps, 'every activity of the run is in the timeline')
              assert.deepStrictEqual(
                activities.map(entry => entry.name),
                lines.map(line => `line:${line}`),
                'the timeline is oldest first and names each step it journaled',
              )
              const ordered = timeline.entries.every((entry, index) => index === 0 || entry.startedAt >= (timeline.entries[index - 1]?.startedAt ?? 0))
              assert.isTrue(ordered, 'the timeline is ordered by start time')
            }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // 500 activities against a real SQLite journal: about 1–2 s on an M-series laptop, several under load.
    30_000,
  )
})
