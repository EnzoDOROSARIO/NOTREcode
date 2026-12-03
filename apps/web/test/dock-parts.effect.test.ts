// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LiveWorkEvents, LiveWorkMessage, LiveWorkNoDeps, LoadLiveWork, StopLive } from '../src/web/views/live-work-component.ts'
import { CancelReminder, LoadReminders, RemindersMessage, RemindersNoDeps } from '../src/web/views/reminders-component.ts'

/**
 * The parts DSH stacks above the composer card: the thread's reminders, and its jobs and subagents still working. Each
 * reads an operation's answer, and an empty answer draws nothing.
 */

describe('the reminders part', () => {
  it.effect('lists the thread’s armed wake-ups and cancels one, then reads the list again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RemindersNoDeps, { threadId: 't1', version: 0 })
      s.expectHas(LoadReminders.make({ threadId: 't1' })).resolve(
        LoadReminders,
        RemindersMessage.Loaded({ reminders: [{ id: 'w1', summary: 'wake t1 on timer 30m' }] }),
      )
      s.expect(Locator.attr('data-reminder', 'w1')).toHaveText(/Reminder · wake t1 on timer 30m.*Cancel/u)
      s.click(Locator.attr('aria-label', 'Cancel: wake t1 on timer 30m'))
      s.expectHas(CancelReminder.make({ threadId: 't1', id: 'w1' })).resolve(CancelReminder, RemindersMessage.Loaded({ reminders: [] }))
      s.expect(Locator.attr('data-reminder', 'w1')).toBeAbsent()
    }),
  )
})

describe('live work above the composer', () => {
  it.effect('names the jobs and subagents still working, one row each, and draws nothing when none run', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LiveWorkNoDeps, { threadId: 't1' })
      s.expectHas(LoadLiveWork.make({ threadId: 't1' })).resolve(
        LoadLiveWork,
        LiveWorkMessage.Loaded({
          live: {
            jobs: [{ name: 'dev server', command: 'pnpm dev', startedAt: 1_000 }],
            subagents: [
              { threadId: 'c1', runId: 'r1', title: 'tests', state: 'running' },
              { threadId: 'c2', runId: 'r2', title: 'docs', state: 'waitingApproval' },
            ],
          },
          now: 66_000,
        }),
      )
      s.expect(Locator.attr('data-part', 'live-processes')).toHaveText(/1 job running.*dev server/u)
      s.expect(Locator.attr('data-part', 'live-subagents')).toHaveText(/2 subagents working.*tests · docs/u)
      // A row opens in place: each job with its command and how long it has run, each subagent with Open and Stop.
      s.click(Locator.attr('data-part', 'live-processes'))
        .expect(Locator.attr('data-live-job', 'dev server'))
        .toHaveText(/dev server.*pnpm dev · 1m 05s.*Stop/u)
      s.click(Locator.attr('data-part', 'live-subagents'))
        .expect(Locator.attr('data-live-subagent', 'r2'))
        .toHaveText(/docs.*waitingApproval.*Open.*Stop/u)
      // Open emits the child's thread for the panel to open; Stop asks the page dialog before anything stops.
      s.click(Locator.inside(Locator.attr('data-live-subagent', 'r1'), Locator.attr('data-live-action', 'open'))).emitted(
        LiveWorkEvents.Open({ kind: 'thread', params: { threadId: 'c1' } }),
      )
      s.click(Locator.inside(Locator.attr('data-live-job', 'dev server'), Locator.attr('data-live-action', 'stop'))).expectHas(
        StopLive.make({ target: { _tag: 'Job', name: 'dev server' } }),
      )
      s.resolve(StopLive, LiveWorkMessage.Stopped())
        .resolve(LoadLiveWork, LiveWorkMessage.Loaded({ live: { jobs: [], subagents: [] }, now: 70_000 }))
        .expect(Locator.attr('data-part', 'live-processes'))
        .toBeAbsent()
      const idle = yield* HtmlScene.make(LiveWorkNoDeps, { threadId: 't2' })
      idle.expectHas(LoadLiveWork.make({ threadId: 't2' })).resolve(LoadLiveWork, LiveWorkMessage.Loaded({ live: { jobs: [], subagents: [] }, now: 0 }))
      idle.expect(Locator.attr('data-part', 'live-processes')).toBeAbsent()
    }),
  )
})
