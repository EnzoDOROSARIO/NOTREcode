import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@notrecode/runtime-contracts/ui'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { SelectField, SelectFieldEvents } from '@notrecode/web-plugin/select-field'
import { Effect } from 'effect'
import type { SubscriptionEntry } from '../src/contracts.ts'
import { LoadSubscriptions, LoadThreads, SetMuted, StopWatch, Subscribe, SubscriptionsMessage, SubscriptionsNoDeps } from '../src/ui/subscriptions.ts'
import { scratch, session } from './harness.ts'

/**
 * The Subscriptions panel (VISION collaboration §27): `threads.subscriptions` both directions, `threads.mute` and
 * `threads.unsubscribe` from a panel the palette opens — until now those were the CLI, the MCP tools and the TUI screen
 * only. The first test reads the plugin's contribution, the rest drive the island itself.
 */

/** Every turn says nothing: this file reads and writes subscriptions, it runs no agent turn. */
const idle = (_request: ModelRequest): ScriptedTurn => ({ text: ['idle'] })

describe('Subscriptions panel', () => {
  it.live('the thread-notify plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const { home } = yield* scratch
      yield* session(
        { home, script: idle },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const entries = yield* kernel.invoke(uiContributions, {})
          const panels = entries.flatMap(entry => (entry._tag === 'PanelKind' && entry.plugin === 'thread-notify' ? [entry] : []))
          assert.deepStrictEqual(
            panels.map(panel => [panel.id, panel.title, panel.source._tag, panel.source._tag === 'Island' ? panel.source.module : panel.source._tag]),
            [['subscriptions', 'Subscriptions', 'Island', '@notrecode/thread-notify/ui/subscriptions']],
          )
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

/** One recorded subscription as `threads.subscriptions` answers it. */
const entry = (thread: string, over: Partial<SubscriptionEntry> = {}): SubscriptionEntry => ({
  thread,
  title: thread,
  muted: false,
  source: 'create',
  since: 1_700_000_000_000,
  events: ['turn', 'question', 'goal'],
  ...over,
})

/** The threads the picker offers, newest first. */
const threadsLoaded = (threads: ReadonlyArray<{ id: string; title: string }>, opened = '') =>
  SubscriptionsMessage.ThreadsLoaded({ threads: [...threads], opened })

/** The picker's way to another thread: open it, then press that thread's row. */
const pick = (id: string) => [Locator.attr('data-subscriptions-pick'), Locator.attr('data-subscriptions-choice', id)] as const

const loaded = (thread: string, watching: ReadonlyArray<SubscriptionEntry>, watchers: ReadonlyArray<SubscriptionEntry>) =>
  SubscriptionsMessage.Loaded({ thread, watching: [...watching], watchers: [...watchers] })

const inList = (id: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('id', id), locator)

const inPair = (pair: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-pair', pair), locator)

/** What the picker offers: two threads, so a pick can move the panel off its opening thread. */
const threads = [
  { id: 't1', title: 'Billing exporter' },
  { id: 't2', title: 'Release notes' },
]

/** `t1` hears `t2` and wakes for it; `t2`'s own title is known. */
const hears = entry('t2', { title: 'Release notes' })
/** A thread that hears `t1` quietly, and is gone: a stale subscription still lists, and can still be stopped. */
const heardBy = entry('t3', { title: null, muted: true, source: 'prompt' })

describe('Subscriptions on Effect UI', () => {
  it.effect('scene: the panel lists both directions and mutes and stops one pair', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      s.resolve(LoadThreads, threadsLoaded(threads))
        // A panel opens on the newest thread and reads its subscriptions at once.
        .resolve(LoadSubscriptions, loaded('t1', [hears], [heardBy]))
        // Both directions are two lists, each with the other thread's title or `(gone)`, and whether it wakes.
        .expect(inList('subscriptions-hears', Locator.text('Release notes')))
        .toExist()
        .expect(inList('subscriptions-hears', Locator.text('wakes')))
        .toExist()
        .expect(inList('subscriptions-heard-by', Locator.text('(gone)')))
        .toExist()
        .expect(inList('subscriptions-heard-by', Locator.text('muted')))
        .toExist()
        // Mute on a `Hears` row mutes the pair with the picked thread as the subscriber and the row's thread as the target.
        .click(inPair('t1:t2', Locator.attr('data-action', 'mute')))
        .expectExact(SetMuted.make({ subscriber: 't1', target: 't2', muted: true }))
        .resolve(SetMuted, SubscriptionsMessage.Changed())
        .resolve(LoadSubscriptions, loaded('t1', [{ ...hears, muted: true }], [heardBy]))
        .expect(inPair('t1:t2', Locator.text('muted')))
        .toExist()
        .expect(inPair('t1:t2', Locator.attr('data-action', 'mute')))
        .toHaveText('Unmute')
        // A pick of another thread reads that thread instead, and an empty pair list says so.
        .click(pick('t2')[0])
        .click(pick('t2')[1])
        .resolve(LoadSubscriptions, loaded('t2', [], []))
        .expect(Locator.attr('data-subscriptions-empty'))
        .toHaveText(/Listens to no thread, and no thread listens to it/)
        .click(pick('t1')[0])
        .click(pick('t1')[1])
        .resolve(LoadSubscriptions, loaded('t1', [hears], [heardBy]))
        // Stop is a person's second press: the first arms the row and issues nothing.
        .click(inPair('t1:t2', Locator.attr('data-action', 'stop')))
        .expect(inPair('t1:t2', Locator.attr('data-action', 'stop')))
        .toHaveText('Press again to stop')
        .click(inPair('t1:t2', Locator.attr('data-action', 'stop')))
        .expectExact(StopWatch.make({ subscriber: 't1', target: 't2' }))
        .resolve(StopWatch, SubscriptionsMessage.Changed())
        .resolve(LoadSubscriptions, loaded('t1', [], [heardBy]))
        .expect(Locator.attr('data-pair', 't1:t2'))
        .toBeAbsent()
        // A `Heard by` row is the other way round: its thread is the subscriber, the picked thread the target.
        .click(inPair('t3:t1', Locator.attr('data-action', 'stop')))
        .expect(inPair('t3:t1', Locator.attr('data-action', 'stop')))
        .toHaveText('Press again to stop')
        .click(inPair('t3:t1', Locator.attr('data-action', 'stop')))
        .expectExact(StopWatch.make({ subscriber: 't3', target: 't1' }))
        .resolve(StopWatch, SubscriptionsMessage.Changed())
        .resolve(LoadSubscriptions, loaded('t1', [], []))
    }),
  )

  // Owner-approved (2026-12-05): Subscriptions… in a thread's ⋯ opens the panel on that thread (Slack's channel menu
  // opens that channel's notification settings), and "Hear another thread" subscribes it with the events it chooses.
  it.effect('scene: opened on a thread it reads that one, and Hear another thread subscribes it to the chosen events', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      const three = [...threads, { id: 't3', title: 'Lead' }]
      s.resolve(LoadThreads, threadsLoaded(three, 't2'))
        .expectExact(LoadSubscriptions.make({ thread: 't2' }))
        .resolve(LoadSubscriptions, loaded('t2', [], []))
        // The picked thread and the ones it already hears are not offered; Subscribe waits for a pick.
        .expect(Locator.attr('data-action', 'subscribe'))
        .toBeDisabled()
        .childEmit(SelectField, 'target', SelectFieldEvents.Changed({ value: 't3' }))
        .click(Locator.attr('data-event-toggle', 'question'))
        .expect(Locator.attr('data-event-toggle', 'question'))
        .toHaveAttribute('aria-pressed', 'false')
        .click(Locator.attr('data-event-toggle', 'goal'))
        .click(Locator.attr('data-action', 'subscribe'))
        .expectExact(Subscribe.make({ subscriber: 't2', target: 't3', events: ['turn'] }))
        .resolve(Subscribe, SubscriptionsMessage.Changed())
        .resolve(LoadSubscriptions, loaded('t2', [entry('t3', { title: 'Lead', source: 'manual', events: ['turn'] })], []))
        .expect(inPair('t2:t3', Locator.attr('data-events', 'turn')))
        .toHaveText('turns')
        // A refusal (a pair that would wake two threads forever) is said as the server says it.
        .childEmit(SelectField, 'target', SelectFieldEvents.Changed({ value: 't1' }))
        .click(Locator.attr('data-action', 'subscribe'))
        .expectExact(Subscribe.make({ subscriber: 't2', target: 't1', events: ['turn'] }))
        .resolve(Subscribe, SubscriptionsMessage.Failed({ message: 'thread t2 would watch t1, which already reaches it' }))
        .expect(Locator.attr('id', 'subscriptions-error'))
        .toHaveText(/already reaches it/u)
    }),
  )

  it.effect('scene: two panels keep their own picked thread and their own armed row', () =>
    Effect.gen(function* () {
      const one = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      const two = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      one.resolve(LoadThreads, threadsLoaded(threads)).resolve(LoadSubscriptions, loaded('t1', [hears], []))
      two.resolve(LoadThreads, threadsLoaded(threads)).resolve(LoadSubscriptions, loaded('t1', [hears], []))
      // A Stop armed in one panel leaves the other panel's row alone.
      two.click(inPair('t1:t2', Locator.attr('data-action', 'stop')))
      two.expect(inPair('t1:t2', Locator.attr('data-action', 'stop'))).toHaveText('Press again to stop')
      one.expect(inPair('t1:t2', Locator.attr('data-action', 'stop'))).toHaveText('Stop')
      // The first panel moves to another thread; the second keeps the one it opened on.
      one
        .click(pick('t2')[0])
        .click(pick('t2')[1])
        .resolve(LoadSubscriptions, loaded('t2', [], []))
      one.expect(Locator.attr('data-subscriptions-empty')).toExist()
      two.expectNone()
      two.expect(inList('subscriptions-hears', Locator.text('Release notes'))).toExist()
    }),
  )

  it.effect('scene: a read that failed shows the alert and neither empty sentence', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      const failure = 'ThreadWatchRefused: a thread reads only its own subscriptions — pass the thread a person is looking at.'
      s.resolve(LoadThreads, threadsLoaded(threads))
        .resolve(LoadSubscriptions, SubscriptionsMessage.Failed({ message: failure }))
        .expect(Locator.attr('id', 'subscriptions-error'))
        .toHaveText(failure)
        .expect(Locator.attr('role', 'alert'))
        .toExist()
        .expect(Locator.attr('data-subscriptions-empty'))
        .toBeAbsent()
        .expect(Locator.text('Listens to no thread.'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a panel opened on a thread reads that thread, not the newest', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      s.resolve(LoadThreads, threadsLoaded(threads, 't2'))
        .expectExact(LoadSubscriptions.make({ thread: 't2' }))
        .resolve(LoadSubscriptions, loaded('t2', [], [entry('t1', { title: 'Billing exporter' })]))
        .expect(Locator.attr('data-subscriptions-pick'))
        .toHaveText(/Release notes/)
    }),
  )

  it.effect('scene: the thread is picked from a searchable list, never a native select', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      s.resolve(LoadThreads, threadsLoaded(threads))
        .resolve(LoadSubscriptions, loaded('t1', [hears], []))
        .expect(Locator.tag('select'))
        .toBeAbsent()
        .click(Locator.attr('data-subscriptions-pick'))
        .type(Locator.attr('data-subscriptions-search'), 'billing')
        .expect(Locator.attr('data-subscriptions-choice', 't2'))
        .toBeAbsent()
        .expect(Locator.attr('data-subscriptions-choice', 't1'))
        .toExist()
    }),
  )

  it.effect('scene: one empty direction is one quiet line, never an empty bordered box', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubscriptionsNoDeps, {})
      s.resolve(LoadThreads, threadsLoaded(threads))
        .resolve(LoadSubscriptions, loaded('t1', [hears], []))
        .expect(Locator.attr('data-subscriptions-none', 'heard-by'))
        .toHaveText('No thread listens to this one.')
        .expect(Locator.attr('id', 'subscriptions-heard-by'))
        .toBeAbsent()
    }),
  )
})
