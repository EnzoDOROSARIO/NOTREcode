import { assert, describe, it } from '@effect/vitest'
import { ActivityEntry, activityList, KindReport } from '@maocode/activity/contracts'
import { Effect, Exit, Option, Schema } from 'effect'
import scenes from '../../../plugins/activity/ui/scenes.ts'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'

/**
 * The Activity panel from its scenes (`plugins/activity/ui/scenes.ts`, plans/sandbox.md chunk A): the timeline the island
 * draws, decoded through `activity.list`'s own output Schema by the scene's fake kernel — the same fixtures the browser
 * showcase and the screenshot runner draw.
 *
 * The row that matters most is the kind report beside the rows: a kind the caller may not read is a line the panel prints,
 * never a silently shorter timeline. This test proves a scene carries both halves of that answer, and that a scene
 * answers only the read it declares.
 */

/** The scenes the reads use, as the declaration holds them. */
const fixtureScene = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return found
}

const kernelFor = (id: string) => Effect.runSync(SceneKernel.make({ scene: id, fixtures: fixtureScene(id).fixtures }))

const listInput: typeof activityList.input.Type = { limit: 100 }

/** The failure a faked call ended with, whatever kind of failure it is: the kernel resolves it, the scene refuses it. */
const failureOf = <A, E>(effect: Effect.Effect<A, E>): E => Option.getOrThrow(Exit.findErrorOption(Effect.runSync(Effect.exit(effect))))

/** What a scene answers `activity.list` with, decoded through the operation's own Schema. */
const timelineOf = (scene: string) =>
  Schema.decodeUnknownSync(Schema.Struct({ entries: Schema.Array(ActivityEntry), kinds: Schema.Array(KindReport) }))(
    Effect.runSync(kernelFor(scene).client.invoke(activityList, listInput)),
  )

describe('the Activity panel from its scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(each => `${each.id} ${each.state} ${each.viewport}`),
      [
        'activity-empty empty desktop',
        'activity-loading loading desktop',
        'activity-error error desktop',
        'activity-populated populated desktop',
        'activity-phone phone phone',
      ],
    )
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/activity/ui/scenes.ts', scenes }]), [
      'activity-empty',
      'activity-error',
      'activity-loading',
      'activity-phone',
      'activity-populated',
    ])
  })

  it('the populated scene is one row per kind, newest first, with the row a person can dig into', () => {
    const timeline = timelineOf('activity-populated')
    assert.deepStrictEqual(
      timeline.entries.map(entry => `${entry.kind} ${entry.level} ${entry.at}`),
      [
        'run error 1765999900000',
        'decision warn 1765999800000',
        'health warn 1765999700000',
        'trigger info 1765999600000',
        'plugin info 1765999500000',
        'session info 1765999400000',
      ],
    )
    assert.deepStrictEqual(
      timeline.entries.map(entry => `${entry.id} ${entry.inspect === null ? 'no command' : entry.inspect}`),
      [
        'run:run_7f3a mao runs show run_7f3a',
        'decision:dec_5c1d mao traces list',
        'health:usage.record|the usage write failed health.list',
        'trigger:trg_nightly mao triggers history trg_nightly',
        'plugin:@maocode/skills@3 mao plugins history',
        'session:srv_42 mao server history',
      ],
    )
  })

  it('the populated scene reports the kind it may not read beside the rows, never as a shorter timeline', () => {
    const timeline = timelineOf('activity-populated')
    assert.deepStrictEqual(
      timeline.kinds.filter(kind => kind.state !== 'ok').map(kind => `${kind.kind} ${kind.state} ${kind.count} ${kind.message ?? ''}`),
      ['decision withheld 0 You are not the installation owner: a decision names what another participant did.'],
    )
  })

  it('the empty scene is every kind read and nothing in it: the panel says so instead of naming a kind', () => {
    const timeline = timelineOf('activity-empty')
    assert.deepStrictEqual(timeline.entries, [])
    assert.deepStrictEqual(
      timeline.kinds.map(kind => `${kind.kind} ${kind.state} ${kind.count}`),
      ['run ok 0', 'decision ok 0', 'trace ok 0', 'health ok 0', 'trigger ok 0', 'plugin ok 0', 'session ok 0'],
    )
  })

  it('the error scene fails activity.list with the message the panel shows, as the kernel’s own failure', () => {
    const kernel = kernelFor('activity-error')
    assert.include(failureOf(kernel.client.invoke(activityList, listInput)).message, 'database is locked')
    assert.deepStrictEqual(kernel.refusedCalls(), [])
  })

  it('the loading scene answers nothing, and the phone scene draws the populated rows', () => {
    const loading = kernelFor('activity-loading')
    assert.include(failureOf(loading.client.invoke(activityList, listInput)).message, 'activity.list has no answer in scene activity-loading')
    assert.deepStrictEqual(
      loading.refusedCalls().map(refusal => refusal.operation),
      ['activity.list'],
    )
    assert.deepStrictEqual(
      timelineOf('activity-phone').entries.map(entry => entry.id),
      timelineOf('activity-populated').entries.map(entry => entry.id),
    )
  })

  it('a scene answers only what it declares: another operation is refused inside the populated scene', () => {
    const kernel = kernelFor('activity-populated')
    const failure = failureOf(kernel.client.invokeById('threads.list', { limit: 5 }))
    assert.include(failure.message, 'threads.list has no answer in scene activity-populated')
    assert.include(failure.hint ?? '', 'a scene never falls through to a live kernel')
    assert.deepStrictEqual(
      kernel.refusedCalls().map(refusal => refusal.operation),
      ['threads.list'],
    )
  })
})
