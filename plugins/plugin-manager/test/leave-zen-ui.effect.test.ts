// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { OperationDef, UnaryKind } from '@notrecode/kernel/operation'
import { KernelClient } from '@notrecode/web-plugin/client'
import { PageDialog, pageDialogs } from '@notrecode/web-plugin/dialog'
import { Command } from '@effect/ui'
import { Effect, Fiber, Schedule, Schema, Stream } from 'effect'
import type { PresetLeaveResult, RevertedItem } from '../src/contracts.ts'
import { Presets } from '../src/preset-document.ts'
import { leaveZenCommand, leaveZenItem, zenModeCommand } from '../src/ui-metadata.ts'
import { AskLeave, ExplainFailure, LeaveZen, LeaveZenMessage, leaveWords, leaveZenComponent, PreviewLeave, readActive } from '../src/ui/leave-zen.ts'

/**
 * The Leave zen mode control (`threads.list-toolbar`): drawn only while the zen preset is on, its press previews what goes
 * back in presets.leave before asking in the page dialog, and only the dialog's confirm writes. A failure says why and
 * the next step in the dialog.
 */

const restored = (id: string): RevertedItem => ({ kind: 'plugin', id, outcome: 'restored', reason: null })
const items = [restored('web'), restored('reviews')]
const edited: RevertedItem = { kind: 'plugin', id: 'threads', outcome: 'restored', reason: null, edited: ['listSort', 'listDisplay'] }
const preview: PresetLeaveResult = { pack: 'zen', items, files: [], generation: null }
const changedPreview: PresetLeaveResult = { pack: 'zen', items: [restored('web'), edited], files: [], generation: null }
const left: PresetLeaveResult = {
  pack: 'zen',
  items,
  files: [{ file: '<home>/config.json', change: 'plugins.builtin.web.config = {"phoneBar":{"places":[]}}' }],
  generation: { generation: 4, added: [], removed: [], changed: ['web'] },
}

/** The operation refuses with its own declared error, as the page receives it. */
const refuse = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, error: unknown): Effect.Effect<never, E> =>
  operation.error === undefined
    ? Effect.die(`${operation.id} declares no error`)
    : Schema.decodeUnknownEffect(operation.error)(error).pipe(Effect.orDie, Effect.flatMap(Effect.fail))

const refusal = { _tag: 'PluginOperationFailed', message: 'the record cannot be read', hint: 'run notre presets catalog' }

/** A page client answering from a map, recording every operation id and input it is asked to run. */
const recording = (answers: Readonly<Record<string, PresetLeaveResult>>) => {
  const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
  const client = KernelClient.of({
    participant: { id: 'local', kind: 'human' },
    invoke: (operation, input) =>
      Effect.suspend(() => {
        calls.push({ operation: operation.id, input })
        const answer = answers[operation.id]
        return answer === undefined ? refuse(operation, refusal) : Schema.decodeUnknownEffect(operation.output)(answer).pipe(Effect.orDie)
      }),
    invokeById: () => Effect.die('unused'),
    stream: () => Stream.empty,
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

  return { client, calls }
}

/** The page dialog the command opened, awaited as a signal (the ask starts on its own fiber). */
const pendingDialog = Effect.suspend(() => {
  const pending = pageDialogs.pending()
  return pending === undefined ? Effect.fail('no dialog yet') : Effect.succeed(pending)
}).pipe(Effect.retry(Schedule.spaced('10 millis')), Effect.timeout('2 seconds'))

const call = <A>(effect: Effect.Effect<A, never, Command.FrameworkService>) => {
  // SAFETY: the command type names the page framework; these commands read none of it.
  return effect as Effect.Effect<A>
}

const button = HtmlLocator.role('button', { name: 'Leave zen mode' })

describe('Leave zen mode', () => {
  it.effect('draws nothing while zen is off and the button when presets.active names zen', () =>
    Effect.gen(function* () {
      const off = yield* HtmlScene.make(leaveZenComponent, {})
      off.subscription('active', LeaveZenMessage.Loaded({ active: false }))
      off.expect(button).toBeAbsent().expect(Locator.attr('data-leave-zen', 'none')).toExist()

      const on = yield* HtmlScene.make(leaveZenComponent, {})
      on.subscription('active', LeaveZenMessage.Loaded({ active: true }))
      on.expect(button).toExist().expect(button).toHaveText('')
      on.expect(button).toHaveAttribute('aria-label', 'Leave zen mode')
      on.expect(button).toHaveAttribute('data-tip', 'Leave zen mode')
      const icon = Locator.inside(button, Locator.attr('data-part', 'leave-zen-icon'))
      on.expect(icon).toExist()
      on.expect(icon).toHaveAttribute('aria-hidden', 'true')
    }),
  )

  it.effect('the press previews first, Cancel writes nothing, and only the dialog confirmation leaves', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(leaveZenComponent, {})
      s.subscription('active', LeaveZenMessage.Loaded({ active: true }))
        .click(button)
        .expectExact(PreviewLeave.make())
        .resolve(PreviewLeave, LeaveZenMessage.Previewed({ result: preview }))
        .expectExact(AskLeave.make({ items }))
        .resolve(AskLeave, LeaveZenMessage.Declined())
        .expect(button)
        .toExist()
        .click(button)
        .expectExact(PreviewLeave.make())
        .resolve(PreviewLeave, LeaveZenMessage.Previewed({ result: preview }))
        .expectExact(AskLeave.make({ items }))
        .resolve(AskLeave, LeaveZenMessage.LeaveConfirmed())
        .expectExact(LeaveZen.make())
        .resolve(LeaveZen, LeaveZenMessage.Left({ result: left }))
        .expect(button)
        .toBeAbsent()
    }),
  )

  it.effect('a second yes to put changes back leaves with restore restored; the first yes with nothing edited does not', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(leaveZenComponent, {})
      s.subscription('active', LeaveZenMessage.Loaded({ active: true }))
        .click(button)
        .expectExact(PreviewLeave.make())
        .resolve(PreviewLeave, LeaveZenMessage.Previewed({ result: changedPreview }))
        .expectExact(AskLeave.make({ items: changedPreview.items }))
        .resolve(AskLeave, LeaveZenMessage.LeaveRestored())
        .expectExact(LeaveZen.make({ restore: 'restored' }))
        .resolve(LeaveZen, LeaveZenMessage.Left({ result: left }))
        .expect(button)
        .toBeAbsent()
    }),
  )

  it.effect('a failed leave hands the reason and its next step to the dialog, and keeps it visible', () =>
    Effect.gen(function* () {
      const message = 'the record cannot be read — run notre presets catalog'
      const s = yield* HtmlScene.make(leaveZenComponent, {})
      s.subscription('active', LeaveZenMessage.Loaded({ active: true }))
        .click(button)
        .expectExact(PreviewLeave.make())
        .resolve(PreviewLeave, LeaveZenMessage.Failed({ message }))
        .expectExact(ExplainFailure.make({ message }))
        .expect(Locator.attr('role', 'alert'))
        .toHaveText(message)
        .resolve(ExplainFailure, LeaveZenMessage.Acknowledged())
    }),
  )

  it.effect('the preview runs presets.leave without confirm, and LeaveZen confirms the same operation', () =>
    Effect.gen(function* () {
      const { client, calls } = recording({ 'presets.leave': preview })
      const previewRun = yield* PreviewLeave.pipe(Effect.provide(PreviewLeave.layer), Effect.provideService(KernelClient, client))
      const answer = yield* call(previewRun({}))
      assert.deepStrictEqual(answer, LeaveZenMessage.Previewed({ result: preview }))
      assert.deepStrictEqual(calls, [{ operation: 'presets.leave', input: { name: 'zen' } }], 'the preview never carries confirm')

      const plainClient = recording({ 'presets.leave': left })
      const plainRun = yield* LeaveZen.pipe(Effect.provide(LeaveZen.layer), Effect.provideService(KernelClient, plainClient.client))
      const plainAnswer = yield* call(plainRun({}))
      assert.deepStrictEqual(plainAnswer, LeaveZenMessage.Left({ result: left }))
      assert.deepStrictEqual(plainClient.calls, [{ operation: 'presets.leave', input: { name: 'zen', confirm: true } }])

      const restoredClient = recording({ 'presets.leave': left })
      const restoredRun = yield* LeaveZen.pipe(Effect.provide(LeaveZen.layer), Effect.provideService(KernelClient, restoredClient.client))
      const restoredAnswer = yield* call(restoredRun({ restore: 'restored' }))
      assert.deepStrictEqual(restoredAnswer, LeaveZenMessage.Left({ result: left }))
      assert.deepStrictEqual(restoredClient.calls, [{ operation: 'presets.leave', input: { name: 'zen', confirm: true, restore: 'restored' } }])
    }),
  )

  it.effect('asks presets.active about zen alone, and a refused read hides the control', () =>
    Effect.gen(function* () {
      const { client, calls } = recording({})
      const answer = yield* readActive.pipe(Effect.provideService(KernelClient, client))
      assert.deepStrictEqual(answer, LeaveZenMessage.Loaded({ active: false }))
      assert.deepStrictEqual(calls, [{ operation: 'presets.active', input: { name: 'zen' } }])
    }),
  )

  it.effect('a refused leave fails with the page words: why, then the next step', () =>
    Effect.gen(function* () {
      const { client } = recording({})
      const run = yield* LeaveZen.pipe(Effect.provide(LeaveZen.layer), Effect.provideService(KernelClient, client))
      const answer = yield* call(run({}))
      assert.deepStrictEqual(answer, LeaveZenMessage.Failed({ message: 'the record cannot be read — run notre presets catalog' }))
    }),
  )

  it.effect('the dialog starts with the every-device sentence and lists every value going back with one confirm', () =>
    Effect.gen(function* () {
      const ask = yield* AskLeave.pipe(Effect.provide(AskLeave.layer), Effect.provide(PageDialog.layer))
      const fiber = yield* Effect.forkChild(call(ask({ items })), { startImmediately: true })
      const pending = yield* pendingDialog
      assert.strictEqual(pending.request.title, 'Leave zen mode?')
      assert.strictEqual(
        pending.request.body,
        'This changes every device that uses this server. To turn zen mode back on, open Search and type “zen”.\n\nBack to how it was before zen mode:\n• web\n• reviews',
      )
      assert.deepInclude(pending.request.choices, { id: 'confirm', label: 'Leave', tone: 'primary' })
      yield* pageDialogs.answer({ id: pending.id, choice: 'confirm', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(fiber), LeaveZenMessage.LeaveConfirmed())
      assert.isUndefined(pageDialogs.pending(), 'no second question when nothing was edited')
    }).pipe(Effect.ensuring(pageDialogs.close())),
  )

  it.effect('the first question names changed keys, and the second question asks only then and puts them back on yes', () =>
    Effect.gen(function* () {
      const ask = yield* AskLeave.pipe(Effect.provide(AskLeave.layer), Effect.provide(PageDialog.layer))
      const fiber = yield* Effect.forkChild(call(ask({ items: changedPreview.items })), { startImmediately: true })
      const first = yield* pendingDialog
      assert.strictEqual(first.request.title, 'Leave zen mode?')
      assert.isTrue(first.request.body?.startsWith('This changes every device that uses this server.'))
      assert.include(first.request.body ?? '', 'Back to how it was before zen mode:\n• web\n• threads')
      assert.include(first.request.body ?? '', 'You changed these since, they stay:\n• threads — listSort, listDisplay')
      yield* pageDialogs.answer({ id: first.id, choice: 'confirm', by: 'human' })
      const second = yield* pendingDialog
      assert.strictEqual(second.request.title, 'Put your changes back too?')
      assert.include(second.request.body ?? '', '• threads — listSort, listDisplay')
      assert.include(second.request.body ?? '', 'Cancel keeps them')
      assert.include(second.request.body ?? '', 'still leaves zen')
      assert.deepInclude(second.request.choices, { id: 'confirm', label: 'Put them back', tone: 'primary' })
      yield* pageDialogs.answer({ id: second.id, choice: 'confirm', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(fiber), LeaveZenMessage.LeaveRestored())
    }).pipe(Effect.ensuring(pageDialogs.close())),
  )

  it.effect('the second question no keeps the edits and still leaves', () =>
    Effect.gen(function* () {
      const ask = yield* AskLeave.pipe(Effect.provide(AskLeave.layer), Effect.provide(PageDialog.layer))
      const fiber = yield* Effect.forkChild(call(ask({ items: changedPreview.items })), { startImmediately: true })
      const first = yield* pendingDialog
      yield* pageDialogs.answer({ id: first.id, choice: 'confirm', by: 'human' })
      const second = yield* pendingDialog
      assert.strictEqual(second.request.title, 'Put your changes back too?')
      yield* pageDialogs.answer({ id: second.id, choice: 'cancel', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(fiber), LeaveZenMessage.LeaveConfirmed())
    }).pipe(Effect.ensuring(pageDialogs.close())),
  )

  it('the dialog keeps what stays apart from what goes back, with its reason and the keys changed since', () => {
    const kept: RevertedItem = { kind: 'plugin', id: 'checkpoints', outcome: 'kept', reason: 'already on' }
    const removed: RevertedItem = { kind: 'prompt', id: 'Tidy', outcome: 'removed', reason: null }
    assert.strictEqual(
      leaveWords([kept, restored('web'), removed, edited]),
      'Back to how it was before zen mode:\n• web\n• threads\n\nRemoved:\n• prompt Tidy\n\nStays as it is now:\n• checkpoints — already on\n\nYou changed these since, they stay:\n• threads — listSort, listDisplay',
    )
    assert.strictEqual(leaveWords([]), 'Nothing else changes.')
  })

  it.effect('the failure dialog shows why and the next step', () =>
    Effect.gen(function* () {
      const message = 'the record cannot be read — run notre presets catalog'
      const explain = yield* ExplainFailure.pipe(Effect.provide(ExplainFailure.layer), Effect.provide(PageDialog.layer))
      const fiber = yield* Effect.forkChild(call(explain({ message })), { startImmediately: true })
      const pending = yield* pendingDialog
      assert.strictEqual(pending.request.title, 'Leave zen mode failed')
      assert.strictEqual(pending.request.body, message)
      assert.deepInclude(pending.request.choices, { id: 'confirm', label: 'Close', tone: 'primary' })
      yield* pageDialogs.answer({ id: pending.id, choice: 'confirm', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(fiber), LeaveZenMessage.Acknowledged())
    }).pipe(Effect.ensuring(pageDialogs.close())),
  )

  it('the slot item fills threads.list-toolbar and the palette rows run the same preset operations', () => {
    assert.deepInclude(leaveZenItem, {
      _tag: 'SlotItem',
      plugin: 'plugin-manager',
      slot: 'threads.list-toolbar',
      id: 'plugin-manager.leave-zen',
      source: { _tag: 'Island', module: '@notrecode/plugin-manager/ui/leave-zen' },
    })
    assert.deepStrictEqual(zenModeCommand.run, { _tag: 'Operation', operation: 'presets.apply', input: { name: 'zen', confirm: true } })
    assert.deepStrictEqual(leaveZenCommand.run, { _tag: 'Operation', operation: 'presets.leave', input: { name: 'zen', confirm: true } })
    assert.strictEqual(zenModeCommand.title, 'Zen mode')
    assert.strictEqual(zenModeCommand.palette?.[0]?.label, 'Zen mode on all your devices')
    assert.strictEqual(zenModeCommand.palette?.[0]?.keywords, 'zen preset simple minimal quiet focus bar phone search')
    assert.include(zenModeCommand.description, 'every device that uses this server')
    assert.include(Presets.byName('zen')?.description ?? '', 'every device that uses this server')
    assert.notProperty(leaveZenCommand, 'palette', 'a row listed while zen is off would leave nothing')
    assert.deepInclude(leaveZenCommand.rows, { operation: 'presets.active', input: { name: 'zen' }, label: ['Leave zen mode'] })
  })
})
