import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { RunSummary } from '../src/contracts.ts'
import type { EventRow } from '../src/journal.ts'
import { buildTimeline } from '../src/timeline.ts'

/**
 * The inspector's timeline folds a run's journal. A tool that fails the same way on several steps used to read back as
 * one line per failure, which is how a turn that retried a denied shell six times filled the inspector with six
 * identical lines and hid the three failures that were different.
 */

const base = 1_000

const run: RunSummary = {
  runId: 'run-1',
  kind: 'agent.turn',
  threadId: 'thread-1',
  state: 'failed',
  reason: 'a tool failed',
  pendingApproval: null,
  pendingWait: null,
  createdAt: base,
  updatedAt: base + 4_000,
}

type Status = 'started' | 'committed' | 'failed' | 'skipped'

const activity = (seq: number, offset: number, name: string, status: Status, error: string | null = null): EventRow => ({
  seq,
  run_id: run.runId,
  at: base + offset,
  body: { _tag: 'Activity', name, idempotencyKey: `${run.runId}/${seq}`, status, error },
})

const timelineOf = (events: ReadonlyArray<EventRow>) => buildTimeline({ run, events, waits: [], signals: [], children: [], now: base + 9_000 })

const activitiesOf = (events: ReadonlyArray<EventRow>) => timelineOf(events).entries.filter(entry => entry.kind === 'activity')

describe('runs.timeline summarizes repeated tool failures', () => {
  it.effect('the same tool failing the same way on several steps is one entry with a count', () =>
    Effect.sync(() => {
      const denied = 'shell.run exited with code 2: npm test failed'
      const events = [1, 2, 3, 4].flatMap(step => [
        activity(step * 2 - 1, step * 10, `step:${step}:tool:0:shell.run`, 'started'),
        activity(step * 2, step * 10 + 1, `step:${step}:tool:0:shell.run`, 'failed', denied),
      ])
      const activities = activitiesOf(events)
      assert.lengthOf(activities, 1, 'four identical failures read back as one line')
      assert.strictEqual(activities[0]?.status, 'failed')
      assert.strictEqual(activities[0]?.attempts, 4, 'the count of failures is kept')

      const failures = timelineOf(events).failures
      assert.lengthOf(failures, 1)
      assert.deepInclude(failures[0], { tool: 'shell.run', kind: 'exit-code', exitCode: 2, count: 4 })
    }),
  )

  it.effect('two tools refused the same way at the same call index are two failures, each named by its tool', () =>
    Effect.sync(() => {
      // The journal names each call `step:<n>:tool:<i>:<activity>`: the index alone repeats across steps, so grouping on
      // it merged a denied `shell` with a denied `fs.read` that only happened to be the first call of their steps.
      const denied = 'permission denied'
      const events = [
        activity(1, 10, 'step:1:tool:0:shell.run', 'started'),
        activity(2, 11, 'step:1:tool:0:shell.run', 'failed', denied),
        activity(3, 20, 'step:2:tool:0:fs.read', 'started'),
        activity(4, 21, 'step:2:tool:0:fs.read', 'failed', denied),
      ]
      assert.deepStrictEqual(
        timelineOf(events).failures.map(group => [group.tool, group.kind, group.count]),
        [
          ['shell.run', 'permission-denied', 1],
          ['fs.read', 'permission-denied', 1],
        ],
        'one count never spans two tools',
      )
      assert.lengthOf(activitiesOf(events), 2, 'each refused tool keeps its own line')
    }),
  )

  it.effect('a journal written before the tool name was recorded still reads as one group per call', () =>
    Effect.sync(() => {
      const denied = 'permission denied'
      const events = [
        activity(1, 10, 'step:1:tool:0', 'started'),
        activity(2, 11, 'step:1:tool:0', 'failed', denied),
        activity(3, 20, 'step:2:tool:0', 'started'),
        activity(4, 21, 'step:2:tool:0', 'failed', denied),
      ]
      assert.deepStrictEqual(
        timelineOf(events).failures.map(group => [group.tool, group.count]),
        [['tool:0', 2]],
        'an older journal keeps the coordinates it recorded',
      )
    }),
  )

  it.effect('a non-zero exit code, missing telemetry and a permission denial stay three groups', () =>
    Effect.sync(() => {
      const events = [
        activity(1, 10, 'shell.run', 'started'),
        activity(2, 11, 'shell.run', 'failed', 'shell.run exited with code 2: npm test failed'),
        activity(3, 20, 'curl.head', 'started'),
        activity(4, 21, 'curl.head', 'failed', null),
        activity(5, 30, 'shell.run', 'started'),
        activity(6, 31, 'shell.run', 'failed', 'shell.run permission denied: EACCES /etc/hosts'),
      ]
      const timeline = timelineOf(events)
      assert.deepStrictEqual(
        timeline.failures.map(group => [group.tool, group.kind, group.count]),
        [
          ['shell.run', 'exit-code', 1],
          ['curl.head', 'missing-telemetry', 1],
          ['shell.run', 'permission-denied', 1],
        ],
      )
      assert.lengthOf(activitiesOf(events), 3, 'the three kinds are never folded into one line')
      const details = activitiesOf(events).map(entry => entry.detail)
      assert.strictEqual(new Set(details).size, 3, 'each line says which kind of failure it was')
      assert.match(details[1] ?? '', /no telemetry/, 'a failure with nothing recorded says so')
    }),
  )

  it.effect('a different exit code, or another tool failing in between, is its own group', () =>
    Effect.sync(() => {
      const reason = 'shell.run exited with code 2: npm test failed'
      const different = [
        activity(1, 10, 'shell.run', 'started'),
        activity(2, 11, 'shell.run', 'failed', reason),
        activity(3, 20, 'shell.run', 'started'),
        activity(4, 21, 'shell.run', 'failed', 'shell.run exited with code 3: lint failed'),
      ]
      assert.deepStrictEqual(
        timelineOf(different).failures.map(group => [group.kind, group.exitCode, group.count]),
        [
          ['exit-code', 2, 1],
          ['exit-code', 3, 1],
        ],
        'a different exit code is a different failure',
      )
      assert.lengthOf(activitiesOf(different), 1, 'one activity, its two failures listed apart')

      const split = [
        activity(1, 10, 'shell.run', 'failed', reason),
        activity(2, 20, 'curl.head', 'failed', reason),
        activity(3, 30, 'shell.run', 'failed', reason),
      ]
      assert.deepStrictEqual(
        timelineOf(split).failures.map(group => [group.tool, group.count]),
        [
          ['shell.run', 1],
          ['curl.head', 1],
          ['shell.run', 1],
        ],
        'only consecutive failures of one tool are grouped',
      )
    }),
  )
})
