import { definePlugin, Kernel } from '@maocode/kernel'
import { activity, runKind } from '@maocode/runs/authoring'
import { Clock, Effect, Schema } from 'effect'
import { watchtowerReport, watchtowerScan, watchtowerSources } from './contracts.ts'
import { WeeklyOptions } from './options.ts'

const dayMillis = 24 * 60 * 60 * 1000

/** What the weekly run did: `skipped` when the newest scan is younger than `intervalDays` and `force` was not set. */
export const WeeklyResult = Schema.Struct({
  skipped: Schema.Boolean,
  scanId: Schema.NullOr(Schema.String),
  reportId: Schema.NullOr(Schema.String),
})

const WeeklyInput = Schema.Struct({ force: Schema.optionalKey(Schema.Boolean), offline: Schema.optionalKey(Schema.Boolean) })

/**
 * Run kind `watchtower.weekly`: scan, then render (and optionally write) the report, each a journaled activity, so a
 * crash between them resumes at the report instead of scanning twice. It only calls watchtower operations, so it needs
 * `@maocode/runs` and `watchtowerPlugin` loaded beside it. Until a schedules plugin exists, cron or launchd starts it
 * daily or weekly with `mao op run runs.start '{"kind":"watchtower.weekly","input":{}}'`; the interval check makes a
 * daily trigger cheap.
 */
export const watchtowerWeeklyPlugin = (options: WeeklyOptions = {}) =>
  definePlugin({
    id: 'watchtower-weekly',
    version: '0.1.0',
    setup: Effect.map(Schema.decodeUnknownEffect(WeeklyOptions)(options), settings => {
      const intervalMillis = (settings.intervalDays ?? 7) * dayMillis
      return runKind({
        kind: 'watchtower.weekly',
        description: `Scan the watched harnesses and render the comparison report, unless the newest scan is younger than ${settings.intervalDays ?? 7} days (force: true scans anyway). Runs only when the user or a schedule started it.`,
        // The weekly run is `watchtower.scan` then `watchtower.report`, journaled: the scan is what spends (a clone or a
        // fetch per watched source on the owner's machine), so starting it needs the scan capability. Cron and the owner
        // start it locally, where no grant applies.
        startOperation: watchtowerScan.id,
        input: WeeklyInput,
        output: WeeklyResult,
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const due = yield* activity(
              'due',
              Effect.gen(function* () {
                const sources = yield* kernel.invoke(watchtowerSources, {})
                const newest = Math.max(...sources.map(entry => entry.lastScanAt ?? Number.NEGATIVE_INFINITY))
                return input.force === true || (yield* Clock.currentTimeMillis) - newest >= intervalMillis
              }),
              { output: Schema.Boolean },
            )
            if (!due) return { skipped: true, scanId: null, reportId: null }
            const scanId = yield* activity(
              'scan',
              Effect.map(kernel.invoke(watchtowerScan, input.offline === undefined ? {} : { offline: input.offline }), result => result.scanId),
              { output: Schema.String },
            )
            const reportId = yield* activity(
              'report',
              Effect.map(kernel.invoke(watchtowerReport, settings.reportPath === undefined ? {} : { writeTo: settings.reportPath }), result => result.reportId),
              { output: Schema.String },
            )
            return { skipped: false, scanId, reportId }
          }),
      })
    }),
  })
