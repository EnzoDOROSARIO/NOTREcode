import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { runsPlugin, runsWatch } from '@maocode/runs'
import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { type Fire, triggersList, triggersPlugin, triggersRun } from '../../triggers/src/index.ts'
import { watchtowerRuns } from '../src/contracts.ts'
import type { WatchtowerOptions } from '../src/options.ts'
import { watchtowerPlugin } from '../src/plugin.ts'
import { watchtowerScheduleId, watchtowerWeeklyPlugin } from '../src/weekly.ts'
import { copyFixture, database, temporaryDirectory } from './harness.ts'

const ActionRun = Schema.Struct({ runId: Schema.String, kind: Schema.String })

/** One watched fixture project and the home the report is written under. */
const fixtureWorld = Effect.gen(function* () {
  const home = yield* temporaryDirectory
  const alpha = yield* copyFixture('alpha', `${home}/alpha`)
  const options: WatchtowerOptions = {
    home,
    sources: [{ id: 'alpha', name: 'Alpha', localPath: alpha, docs: ['README.md'], packageDirs: ['packages'] }],
  }
  return { home, reportPath: `${home}/weekly.md`, options }
})

/**
 * Runs, triggers and watchtower on one database: the schedule's fire starts the weekly run, and the receipt is written by
 * the run itself, so the test reads it back through `watchtower.runs`. Timer polls are pushed out of the way: the test
 * advances one day on `TestClock`, and a shorter poll would replay thousands of ticks for nothing.
 */
const boot = (input: { readonly options: WatchtowerOptions; readonly reportPath: string; readonly enabled: boolean }) =>
  makeKernel([
    runsPlugin({ timerPollInterval: '8 days' }),
    triggersPlugin({ reconcileInterval: '7 days', restartDelay: '7 days' }),
    watchtowerPlugin(input.options),
    watchtowerWeeklyPlugin({ intervalDays: 1, reportPath: input.reportPath }, { enabled: input.enabled, cadence: '1 day' }),
  ])

/** The registration runs in a fiber the weekly setup forked, which starts once the generation is live. */
const registered = (kernel: Effect.Success<ReturnType<typeof boot>>) =>
  Effect.andThen(Effect.yieldNow, kernel.invoke(triggersList, {})).pipe(
    Effect.repeat({
      times: 200,
      until: triggers => triggers.some(trigger => trigger.id === watchtowerScheduleId),
    }),
    Effect.map(triggers => triggers.find(trigger => trigger.id === watchtowerScheduleId)),
  )

/** The fires the supervisor produces: one queue the test reads from, and nothing polls it. */
const supervise = (kernel: Effect.Success<ReturnType<typeof boot>>) =>
  Effect.gen(function* () {
    const fires = yield* Queue.unbounded<Fire>()
    yield* Effect.forkScoped(Stream.runForEach(kernel.stream(triggersRun, {}), fire => Queue.offer(fires, fire)))
    return fires
  })

/** Waits for the run a fire started to stop, so the receipt is written before the test reads it. */
const settled = (kernel: Effect.Success<ReturnType<typeof boot>>, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.map(event => (event.event._tag === 'Lifecycle' ? event.event.state : 'queued')),
    Stream.filter(state => state === 'completed' || state === 'failed' || state === 'cancelled'),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

describe('watchtower runs', () => {
  it.effect(
    'a schedule the plugin owns leaves one receipt per scan it runs',
    () =>
      Effect.gen(function* () {
        const world = yield* fixtureWorld
        const kernel = yield* boot({ options: world.options, reportPath: world.reportPath, enabled: true })
        const trigger = yield* registered(kernel)
        assert.isDefined(trigger, 'the plugin registered its own trigger by id')
        assert.deepStrictEqual([trigger?.enabled, trigger?.source.type, trigger?.summary], [true, 'timer', 'every 1 day'])

        const fires = yield* supervise(kernel)
        yield* TestClock.adjust('1 day')
        const fire = yield* Queue.take(fires)
        assert.strictEqual(fire.outcome, 'fired', fire.reason)
        const runId = (yield* Schema.decodeUnknownEffect(ActionRun)(fire.result)).runId
        assert.strictEqual(yield* settled(kernel, runId), 'completed')

        const receipts = yield* kernel.invoke(watchtowerRuns, {})
        assert.strictEqual(receipts.length, 1, 'one fire, one receipt')
        const receipt = receipts[0]
        assert.strictEqual(receipt?.sourcesScanned, 1, 'the fixture source was scanned')
        assert.isTrue((receipt?.newItems ?? 0) > 0, 'the first scan of the fixture sees new items')
        assert.isNotNull(receipt?.finishedAt)
        assert.isAbove(receipt?.finishedAt ?? 0, (receipt?.startedAt ?? 0) - 1)
        assert.strictEqual(receipt?.reportPath, world.reportPath, 'the receipt names the report it wrote')
        assert.isNull(receipt?.error)
      }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
    15_000,
  )

  it.effect(
    'the schedule is off by default: no trigger, no fire, no receipt',
    () =>
      Effect.gen(function* () {
        const world = yield* fixtureWorld
        const kernel = yield* boot({ options: world.options, reportPath: world.reportPath, enabled: false })
        const fires = yield* supervise(kernel)
        yield* TestClock.adjust('1 day')
        assert.isTrue(Option.isNone(yield* Queue.poll(fires)), 'nothing fires without the setting')
        assert.deepStrictEqual(yield* kernel.invoke(triggersList, {}), [], 'no trigger was registered')
        assert.deepStrictEqual(yield* kernel.invoke(watchtowerRuns, {}), [], 'nothing to report')
      }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
    15_000,
  )
})
