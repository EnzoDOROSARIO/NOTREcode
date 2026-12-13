// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LiveWork, LiveWorkEvents, LiveWorkMessage } from '../src/web/views/live-work-component.ts'
import { DragQueued, Queue, QueueEvents, QueueMessage } from '../src/web/views/queue-component.ts'

/**
 * DSH's stack above the composer card (owner round 5): the Working row of the running turn and the queue (the goals
 * plugin's Ongoing Goal row is `plugins/goals/test/goal-row.effect.test.ts`). Each row's action is its own message or Command: a queued row emits the `QueueChange` the panel runs as
 * `page.thread.queue`, so a click, a key, a drag and a driver change the queue the same way.
 */

const queued = (id: string, text: string) => ({ id, threadId: 't1', text, createdAt: 0, attachments: [], state: 'queued' as const, error: null })
const three = [queued('q1', 'first'), queued('q2', 'second'), queued('q3', 'third')]
const row = (id: string) => Locator.attr('data-queued', id)
const act = (id: string, part: string) => Locator.inside(row(id), Locator.attr('data-queue-action', part))
const list = Locator.attr('data-part', 'queue-list')

const loadedQueue = (busy: boolean, stopped = false) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Queue, { threadId: 't1', version: 'v1', busy, stopped })

    assert.deepStrictEqual(s.subscriptions, [Subscription.keyOf('queue', ['t1', 'v1'])])
    s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: three })).expectMount(DragQueued({}))
    return s
  })

describe('the queue in the composer stack', () => {
  it.effect('says how many wait and that the top runs first, and folds', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(true)
      s.expect(Locator.attr('data-part', 'queue-header')).toHaveText(/3 queued.*top runs first/u)
      s.expect(Locator.attr('data-queued')).toHaveCount(3)
      s.click(Locator.attr('data-part', 'queue-header')).expect(Locator.attr('data-queued')).toHaveCount(0)
      s.expect(Locator.attr('data-part', 'queue-header')).toHaveAttribute('aria-expanded', 'false')
    }),
  )

  it.effect('a drag to the top draws the new order at once and emits the move', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(true)
      // The handle's pointer reports where the row would land: the line shows above the first row.
      s.mounted(DragQueued, { _tag: 'Over', id: 'q3', index: 0 })
      s.expect(row('q3')).toHaveAttribute('data-dragging', 'true')
      s.expect(row('q1')).toHaveAttribute('data-drop', 'before')
      s.mounted(DragQueued, { _tag: 'Drop', id: 'q3', index: 0 }).emitted(QueueEvents.Change({ id: 'q3', change: { _tag: 'Move', index: 0 } }))
      s.expect(list).toHaveText(/third.*first.*second/u)
      s.expect(row('q3')).toHaveAttribute('data-dragging', 'false')
      // A drop where it started, or a cancelled touch, moves nothing.
      s.mounted(DragQueued, { _tag: 'Over', id: 'q1', index: 1 }).mounted(DragQueued, { _tag: 'Cancel' })
      s.expect(row('q1')).toHaveAttribute('data-dragging', 'false')
    }),
  )

  it.effect('↑ ↓ and Alt+↑/↓ move a row; edit, delete, send now and run next each emit their change', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(true)
      s.expect(act('q1', 'up')).toBeDisabled()
      s.expect(act('q3', 'down')).toBeDisabled()
      s.click(act('q2', 'up')).emitted(QueueEvents.Change({ id: 'q2', change: { _tag: 'Move', index: 0 } }))
      s.expect(list).toHaveText(/second.*first.*third/u)
      s.click(act('q2', 'down')).emitted(QueueEvents.Change({ id: 'q2', change: { _tag: 'Move', index: 1 } }))
      s.keydown(row('q3'), 'ArrowUp', { alt: true })
        .expectDefaultPrevented()
        .emitted(QueueEvents.Change({ id: 'q3', change: { _tag: 'Move', index: 1 } }))
      // Without Alt the row keeps the arrow keys for the page.
      s.keydown(row('q3'), 'ArrowUp').expectIgnored()
      s.click(act('q1', 'edit')).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'Edit' } }))
      s.click(act('q1', 'remove')).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'Remove' } }))
      s.click(act('q1', 'send-now')).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'SendNow' } }))
      s.click(act('q2', 'run-next')).emitted(QueueEvents.Change({ id: 'q2', change: { _tag: 'RunNext' } }))
      // The panel reads the queue again after a change: the stored order wins over the drawn one.
      s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: [three[1]!, three[2]!] }))
      s.expect(Locator.attr('data-queued')).toHaveCount(2)
    }),
  )

  it.effect('with no turn running, send now has nothing to steer and run next sends', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(false)
      s.expect(act('q1', 'send-now')).toBeDisabled()
      s.expect(act('q1', 'run-next')).toBeDisabled(false)
      s.expect(act('q1', 'run-next')).toHaveAttribute('data-tip', 'Send')
    }),
  )

  // QA 2026-12-12 #8: after Stop the queue kept `1 queued` and never said why nothing went out.
  it.effect('after Stop the queue says it is paused, once, and Send now sends the top message', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(false, true)
      const paused = Locator.attr('data-part', 'queue-paused')
      s.expect(paused).toHaveCount(1)
      s.expect(paused).toHaveText(/^Queue paused after Stop.*Send now$/u)
      s.click(Locator.inside(paused, Locator.attr('data-queue-action', 'send-paused'))).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'RunNext' } }))
      // A running turn, or a turn that ended on its own, keeps the queue moving: no line.
      const running = yield* loadedQueue(true, true)
      running.expect(paused).toBeAbsent()
      const idle = yield* loadedQueue(false)
      idle.expect(paused).toBeAbsent()
    }),
  )

  it.effect('a failed row says why and offers Retry; an uncertain row offers Send again, which the panel asks about first', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Queue, { threadId: 't1', version: 'v1', busy: false, stopped: false })
      const failed = { ...queued('q1', 'first'), state: 'failed' as const, error: 'the turn could not start' }
      const uncertain = { ...queued('q2', 'second'), state: 'uncertain' as const, error: 'The server stopped after this message was posted.' }
      s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: [failed, uncertain, queued('q3', 'third')] })).expectMount(
        DragQueued({}),
      )
      s.expect(Locator.inside(row('q1'), Locator.attr('data-state', 'failed'))).toHaveText('Not sent')
      s.expect(Locator.inside(row('q1'), Locator.attr('data-state', 'failed'))).toHaveAttribute('data-tip', 'the turn could not start')
      s.expect(Locator.inside(row('q2'), Locator.attr('data-state', 'uncertain'))).toHaveText('Maybe sent')
      // A waiting row says nothing about itself and offers neither action.
      s.expect(Locator.inside(row('q3'), Locator.attr('data-state'))).toBeAbsent()
      s.expect(act('q3', 'retry')).toBeAbsent()
      s.expect(act('q1', 'send-again')).toBeAbsent()
      s.click(act('q1', 'retry')).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'Retry' } }))
      s.click(act('q2', 'send-again')).emitted(QueueEvents.Change({ id: 'q2', change: { _tag: 'SendAgain' } }))
    }),
  )

  it.effect('a row names the pictures, files and annotations it carries, which go out with it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Queue, { threadId: 't1', version: 'v1', busy: true, stopped: false })
      const picture = (n: number) => ({ _tag: 'AttachmentRef' as const, uri: `artifact:${n}`, mediaType: 'image/png', imageRef: `@Image${n}` })
      const quote = (text: string) => ({ _tag: 'Extension' as const, kind: 'quote', data: { text, comment: '', messageId: '' } })
      const carrying = {
        ...queued('q1', 'look at these'),
        attachments: [
          picture(1),
          picture(2),
          { _tag: 'AttachmentRef' as const, uri: 'artifact:3', mediaType: 'text/plain' },
          quote('a'),
          quote('b'),
          quote('c'),
          quote('d'),
        ],
      }
      s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: [carrying, queued('q2', 'plain')] })).expectMount(
        DragQueued({}),
      )
      s.expect(Locator.inside(row('q1'), Locator.attr('data-queue-carries'))).toHaveText('2 images · 1 file · 4 annotations')
      s.expect(row('q1')).toHaveAttribute('aria-label', 'Queued 1 of 2: look at these, with 2 images · 1 file · 4 annotations')
      s.expect(Locator.inside(row('q2'), Locator.attr('data-queue-carries'))).toBeAbsent()
    }),
  )

  // Owner 2026-12-12: a queued row showed "@Image1" as plain words and its "1 image" opened nothing.
  it.effect('a row draws each @ImageN it carries as the composer does, and its pictures open in the gallery', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Queue, { threadId: 't1', version: 'v1', busy: true, stopped: false })
      const picture = (n: number) => ({
        _tag: 'AttachmentRef' as const,
        uri: `artifact:${n}`,
        mediaType: 'image/png',
        name: `shot-${n}.png`,
        imageRef: `@Image${n}`,
      })
      const carrying = { ...queued('q1', 'compare @Image1 with @Image2 and @Image9'), attachments: [picture(1), picture(2)] }
      s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: [carrying] })).expectMount(DragQueued({}))
      s.expect(Locator.inside(row('q1'), Locator.attr('data-image-reference'))).toHaveCount(2)
      s.expect(row('q1')).toHaveText(/compare @Image1 with @Image2 and @Image9/u)
      s.click(Locator.inside(row('q1'), Locator.attr('data-image-reference', '@Image2'))).emitted(
        QueueEvents.OpenImages({
          images: [
            { uri: 'artifact:2', name: 'shot-2.png' },
            { uri: 'artifact:1', name: 'shot-1.png' },
          ],
        }),
      )
      s.click(Locator.inside(row('q1'), Locator.attr('data-queue-carries'))).emitted(
        QueueEvents.OpenImages({
          images: [
            { uri: 'artifact:1', name: 'shot-1.png' },
            { uri: 'artifact:2', name: 'shot-2.png' },
          ],
        }),
      )
    }),
  )

  it.effect('an empty queue draws nothing but its anchor', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Queue, { threadId: 't1', version: 'v1', busy: false, stopped: false })
      s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: [] }))
      s.expect(Locator.attr('data-part', 'queue-header')).toBeAbsent()
    }),
  )
})

describe('the Working row', () => {
  it.effect("names the running call with the turn's duration, unfolds into the steps, and opens Runs", () =>
    Effect.gen(function* () {
      // `since` is the timeline's own start of the turn (its "Working for" line): the row counts from it, not from the run.
      const s = yield* HtmlScene.make(LiveWork, { threadId: 't1', runId: 'r1', busy: true, since: 1_000 })
      assert.includeMembers([...s.subscriptions], [Subscription.keyOf('calls', ['t1']), Subscription.keyOf('turn', ['r1']), 'tick'])
      const turn = Subscription.keyOf('calls', ['t1'])
      // The first call can arrive before the run's start is read: the start then fills in under it.
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c0', tool: 'fs.glob', detail: 'Fs glob *.md', at: 1_500 }))
      s.subscription(Subscription.keyOf('turn', ['r1']), LiveWorkMessage.TurnStarted({ runId: 'r1', startedAt: 1_400 }))
      s.subscription(turn, LiveWorkMessage.Finished({ runId: 'r1', callId: 'c0', failed: false, at: 1_800 }))
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c1', tool: 'fs.read', detail: 'Fs read README.md', at: 2_000 }))
      s.subscription(turn, LiveWorkMessage.Finished({ runId: 'r1', callId: 'c1', failed: false, at: 3_000 }))
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c2', tool: 'shell.exec', detail: 'pnpm exec vitest run', at: 4_000 }))
      s.expect(Locator.attr('data-part', 'working-detail')).toHaveText('pnpm exec vitest run')
      // The turn's time moves with each tick, the same clock as the timeline's "Working for": 5 s, then 57 s, while the
      // call that started at 4 s has run only 2 s (round 2's dock read 0s beside "Working for 6s").
      s.subscription('tick', LiveWorkMessage.Ticked({ now: 6_000 }))
      s.expect(Locator.attr('data-part', 'working-duration')).toHaveText('5s')
      s.subscription('tick', LiveWorkMessage.Ticked({ now: 58_000 }))
      s.expect(Locator.attr('data-part', 'working-duration')).toHaveText('57s')
      s.click(Locator.attr('data-part', 'working-toggle'))
      s.expect(Locator.attr('data-step', 'c0')).toHaveAttribute('data-status', 'done')
      s.expect(Locator.attr('data-step', 'c1')).toHaveAttribute('data-status', 'done')
      s.expect(Locator.attr('data-step', 'c1')).toHaveText(/Fs read.*README\.md.*1s/u)
      s.expect(Locator.attr('data-step', 'c2')).toHaveAttribute('data-status', 'running')
      s.subscription(turn, LiveWorkMessage.Finished({ runId: 'r1', callId: 'c2', failed: true, at: 58_000 }))
      s.expect(Locator.attr('data-step', 'c2')).toHaveAttribute('data-status', 'failed')
      s.expect(Locator.attr('data-part', 'working-duration')).toHaveText('57s')
      s.click(Locator.attr('data-live-action', 'runs')).emitted(LiveWorkEvents.Open({ kind: 'runs', params: {} }))
    }),
  )

  it.effect('a call parked on an approval marks the row, so the stack above the composer may grow for it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LiveWork, { threadId: 't1', runId: 'r1', busy: true, since: 0 })
      const turn = Subscription.keyOf('calls', ['t1'])
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c0', tool: 'demo.write', detail: 'Demo write', at: 1_500 }))
      s.expect(Locator.attr('data-dock-approval', '')).toBeAbsent()
      s.subscription(turn, LiveWorkMessage.Parked({ runId: 'r1', callId: 'c0' }))
      s.expect(Locator.attr('data-part', 'working')).toHaveAttribute('data-dock-approval', '')
    }),
  )

  it.effect('no turn running: no Working row, no turn watch, no tick', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LiveWork, { threadId: 't1', runId: 'r1', busy: false, since: 0 })
      s.expect(Locator.attr('data-part', 'working')).toBeAbsent()
      assert.deepStrictEqual(s.subscriptions, [Subscription.keyOf('calls', ['t1'])])
    }),
  )
})
