// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { CancelReminder, LoadReminders, RemindersEvents, RemindersMessage, RemindersNoDeps } from '../src/web/views/reminders-component.ts'

/**
 * The parts DSH stacks above the composer card: the thread's reminders. It reads an operation's answer, and an empty
 * answer draws nothing. The thread's processes and subagents are their plugins' rows (`plugins/processes/test`,
 * `plugins/delegation/test`).
 */

describe('the automations part', () => {
  it.effect('lists the thread’s armed automations, runs one now, cancels one, and asks the panel for another reminder', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RemindersNoDeps, { threadId: 't1', version: 0 })
      s.expectHas(LoadReminders.make({ threadId: 't1' })).resolve(
        LoadReminders,
        RemindersMessage.Loaded({
          reminders: [
            { id: 'w1', summary: 'wake t1 on timer 30m', fires: 0 },
            { id: 'w2', summary: 'every weekday at 09:00', fires: 3 },
          ],
        }),
      )
      s.expect(Locator.attr('aria-label', 'Automations')).toHaveText(/Automations · 2/u)
      s.expect(Locator.attr('data-reminder', 'w2')).toHaveText(/every weekday at 09:00fired 3×Run nowCancel/u)
      // Run now fires it once and keeps it armed; Cancel disarms it; both read the list again.
      s.click(Locator.attr('aria-label', 'Run now: every weekday at 09:00'))
      s.expectHas(CancelReminder.make({ threadId: 't1', id: 'w2', now: true })).resolve(
        CancelReminder,
        RemindersMessage.Loaded({
          reminders: [
            { id: 'w1', summary: 'wake t1 on timer 30m', fires: 0 },
            { id: 'w2', summary: 'every weekday at 09:00', fires: 4 },
          ],
        }),
      )
      s.click(Locator.attr('aria-label', 'Cancel: wake t1 on timer 30m'))
      s.expectHas(CancelReminder.make({ threadId: 't1', id: 'w1' })).resolve(
        CancelReminder,
        RemindersMessage.Loaded({ reminders: [{ id: 'w2', summary: 'every weekday at 09:00', fires: 4 }] }),
      )
      s.expect(Locator.attr('data-reminder', 'w1')).toBeAbsent()
      // + Remind offers three delays; a pick is the panel's to arm.
      s.click(Locator.attr('data-reminders-action', 'remind'))
        .click(Locator.attr('data-remind-after', '2h'))
        .emitted(RemindersEvents.Remind({ after: '2h' }))
    }),
  )
})
