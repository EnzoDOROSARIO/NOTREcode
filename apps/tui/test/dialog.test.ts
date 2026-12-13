import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber } from 'effect'
import { step } from '../src/app/loop.ts'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { TuiControl, TuiDialogs } from '../src/app/ui-control.ts'
import { Update } from '../src/app/update.ts'
import { type Rect, type Screen, Canvas } from '../src/render/screen.ts'
import { tuiRegions } from '../src/app/regions.ts'
import { view } from '../src/app/view.ts'

/**
 * A dialog is a request a surface draws and answers (`@notrecode/ui-control/dialog`): the web panel and this terminal show
 * the same `PendingDialog`, and a person's keys settle it as surely as a `dialog.answer` call does. Nothing here reaches a
 * kernel: every request arrives from the host the controller subscribes to.
 */

const key = (id: string, text = ''): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text } } })

/** One press through the same `step` the runtime uses, so the controller's key routing is part of what is proved. */
const press = (model: Model, id: string, text = '') => step(model, key(id, text), [])

const boot = (width = 80, height = 24): Model => ({
  ...TuiModel.initial({ width, height, channel: 'local' }),
  connection: 'ready',
  me: 'local',
})

const focusOf = (model: Model): number | null => (model.overlay._tag === 'Dialog' ? model.overlay.focus : null)
const overlayOf = (model: Model): string => model.overlay._tag

const inside = (rect: Rect, x: number, y: number): boolean => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height

/** Every cell holding a drawn character: a wide grapheme's continuation cell holds '' and is skipped. */
const painted = (screen: Screen): ReadonlyArray<{ readonly x: number; readonly y: number; readonly char: string }> => {
  const cells: Array<{ x: number; y: number; char: string }> = []
  for (let y = 0; y < screen.height; y++)
    for (let x = 0; x < screen.width; x++) {
      const char = screen.chars[y * screen.width + x] ?? ' '
      if (char !== ' ' && char !== '') cells.push({ x, y, char })
    }
  return cells
}

describe('a dialog the terminal draws', () => {
  it('moves the focus with tab and the arrows, and wraps both ways', () => {
    const opened = Update.apply(boot(), {
      _tag: 'DialogChanged',
      dialog: {
        id: 'dialog-1',
        request: {
          plugin: 'inbox',
          title: 'Two ways out',
          choices: [
            { id: 'keep', label: 'Keep', tone: 'default' },
            { id: 'discard', label: 'Discard', tone: 'danger' },
          ],
          decidedBy: 'human',
        },
      },
    }).model
    assert.strictEqual(focusOf(opened), 0, 'the safe button holds the keys first')
    assert.strictEqual(focusOf(press(opened, 'tab').model), 1)
    assert.strictEqual(focusOf(press(press(opened, 'tab').model, 'right').model), 2)
    assert.strictEqual(focusOf(press(press(opened, 'tab').model, 'shift+tab').model), 0, 'the previous button wraps')
    assert.strictEqual(focusOf(press(opened, 'left').model), 2, 'and so does the other way')
  })
})

describe('the frame draws a dialog on its own region', () => {
  const model = (width: number, height: number): Model =>
    Update.apply(boot(width, height), {
      _tag: 'DialogChanged',
      dialog: {
        id: 'dialog-1',
        request: {
          plugin: 'inbox',
          title: 'Restart the daemon?',
          body: 'Every thread watching the project reconnects when it comes back, and a run that is mid-step waits for it.',
          choices: [{ id: 'restart', label: 'Restart', tone: 'danger' }],
          decidedBy: 'human',
        },
      },
    }).model

  it('paints every cell inside a named region, the box taking tui.overlay', () => {
    for (const width of [80, 120]) {
      const frame = view(model(width, 24), darkTheme)
      const named = frame.regions.find(region => region.name === 'tui.overlay')
      assert.isDefined(named, `${width}: the box is the overlay region`)
      assert.include(tuiRegions, named?.name)
      const orphans = painted(frame.screen).filter(cell => !frame.regions.some(region => inside(region.rect, cell.x, cell.y)))
      assert.deepStrictEqual(orphans, [], `${width}: no drawn cell falls outside a named region`)
      assert.strictEqual(named?.rect.width, Math.min(60, width - 4), `${width}: the box is at most 60 cells wide`)
      const text = Canvas.toPlainText(frame.screen)
      assert.include(text, 'Restart the daemon?')
      assert.include(text, '[ Cancel ] [ Restart ]', 'one row of buttons, Cancel first')
    }
  })
})

describe('the shared host answers through the keys', () => {
  it.effect('Enter on the focused Cancel cancels the request it was asked', () =>
    Effect.gen(function* () {
      const asking = yield* Effect.forkScoped(
        TuiDialogs.host.confirm({ plugin: 'inbox', title: 'Discard the draft?', confirmLabel: 'Discard', tone: 'danger' }),
      )
      yield* Effect.yieldNow
      const pending = TuiDialogs.pending()
      assert.isDefined(pending, 'asking the host is what a surface draws')
      const opened = Update.apply(boot(), { _tag: 'DialogChanged', dialog: pending }).model
      const answered = press(opened, 'return')
      assert.strictEqual(yield* Fiber.join(asking), false, 'the confirm the person dismissed answers false')
      assert.isUndefined(TuiDialogs.pending(), 'the host holds no dialog once it is answered')
      assert.strictEqual(overlayOf(answered.model), 'None', 'the box closes with the request it showed')
    }),
  )

  it.effect('a number key picks the choice it names, and the asking effect reads who took it', () =>
    Effect.gen(function* () {
      const asking = yield* Effect.forkScoped(
        TuiDialogs.host.ask({
          plugin: 'inbox',
          title: 'Discard the draft?',
          choices: [
            { id: 'keep', label: 'Keep', tone: 'default' },
            { id: 'discard', label: 'Discard', tone: 'danger' },
          ],
          decidedBy: 'human',
        }),
      )
      yield* Effect.yieldNow
      const pending = TuiDialogs.pending()
      assert.isDefined(pending)
      const opened = Update.apply(boot(), { _tag: 'DialogChanged', dialog: pending }).model
      press(opened, 'char', '2')
      assert.deepStrictEqual(yield* Fiber.join(asking), { _tag: 'Chosen', choice: 'discard', by: 'human' })
    }),
  )

  it.effect('answers the request a person is asked through the command, and refuses an agent it', () =>
    Effect.gen(function* () {
      const asking = yield* Effect.forkScoped(
        TuiDialogs.host.confirm({ plugin: 'inbox', title: 'Revoke the pairing?', confirmLabel: 'Revoke', tone: 'danger' }),
      )
      yield* Effect.yieldNow
      const pending = TuiDialogs.pending()
      assert.isDefined(pending)
      let model: Model = Update.apply(boot(), { _tag: 'DialogChanged', dialog: pending }).model
      const controller = yield* TuiControl.make({
        model: () => model,
        commands: TuiControl.commands,
        dispatch: messages =>
          Effect.sync(() => {
            for (const message of messages) model = Update.apply(model, message).model
          }),
      })
      assert.include(
        controller.commands().map(command => command.id),
        'dialog.choose',
        'an agent reaches the open dialog through a command',
      )
      const id = pending?.id ?? ''
      const refused = yield* Effect.flip(controller.run('dialog.choose', { id, choice: 'confirm' }, { _tag: 'agent', name: 'test' }))
      assert.strictEqual(refused.code, 'authority', 'a person’s dialog is refused to an agent by authority')
      assert.isDefined(TuiDialogs.pending(), 'a refusal leaves the question where it was')
      // The same call from a person answers it: the ask resolves and the box closes on the frame.
      const answered = yield* controller.run('dialog.answer', { id, choice: 'confirm' }, { _tag: 'human' })
      assert.deepStrictEqual(answered.record.outcome, 'applied')
      assert.strictEqual(yield* Fiber.join(asking), true)
      assert.strictEqual(overlayOf(model), 'None', 'the frame closes the box the command settled')
      // A request the host no longer holds is a frame refusal, not a caller one.
      const stale = yield* Effect.flip(controller.run('dialog.answer', { id, choice: 'confirm' }, { _tag: 'human' }))
      assert.strictEqual(stale.code, 'precondition')
    }),
  )
})
