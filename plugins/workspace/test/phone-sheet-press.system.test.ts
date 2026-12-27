import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, seeGone, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { coldLoad, makeFolders } from './new-thread-folders.ts'

const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/**
 * With the floating phone look (`web.floatingPhoneLook`), a phone's bottom sheets close on a press outside their own element (`swipe-dismiss.ts`) and swallow that tap. So
 * whatever a sheet offers has to be drawn inside it: each control that leads further is tapped here with a real finger,
 * and the sheet is still there, or closed because the tap chose something.
 */
describe('web: a tap inside a phone sheet', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'reaches the fallbacks of the model sheet, the clone form, the branches and the machine form',
      () =>
        Effect.gen(function* () {
          const { project, server } = yield* makeFolders
          const { open, invoke, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Hi.'] }]), { devArgs: ['--project', server], lastFolder: '' })
          yield* invoke('config.set', { key: 'web.floatingPhoneLook', value: true })
          yield* invoke('projects.add', { path: project })
          yield* invoke('workspaces.startDefault', { project, mode: 'workspace' })
          // A name only, signed in to nothing: its models can be chosen, and nothing here calls a provider.
          yield* invoke('accounts.add', { id: 'vibe-1', kind: 'vibe', displayName: 'Mistral Vibe' })
          const page = yield* open(phone, coldLoad)
          const tap = (selector: string) => Effect.promise(() => page.locator(selector).filter({ visible: true }).first().tap({ timeout: 10_000 }))
          const row = '[data-part="start-bar-row"]'
          /** The room between a sheet's handle, its first part, and what is drawn highest in its search row: a switch beside the field may be taller. */
          const handleGap = (sheet: string) =>
            Effect.promise(() =>
              page
                .locator(sheet)
                .filter({ visible: true })
                .first()
                .evaluate(node => {
                  const parts = Array.from(node.querySelector('input')?.parentElement?.children ?? [])
                  const top = Math.min(...parts.map(part => part.getBoundingClientRect().top))
                  return Math.round(top - (node.firstElementChild?.getBoundingClientRect().bottom ?? 0))
                }),
            )

          // The model sheet: Add fallback, a choice, Cancel.
          const other = '#picker-list [role="option"][data-value^="model:"]:not([disabled]):not([data-selected="true"])'
          yield* seeVisible(page, '#model-chip', 20_000)
          yield* tap('#model-chip')
          yield* seeVisible(page, other, 20_000)
          const gap = yield* handleGap('#model-picker')
          assert.isAtLeast(gap, 6, 'the handle stands clear of the search field')
          yield* tap('#picker-add-fallback')
          yield* seeVisible(page, '#picker-fallback-banner', 10_000)
          yield* tap(other)
          yield* seeVisible(page, '#model-picker [data-fallback]', 10_000)
          yield* tap('#picker-add-fallback')
          yield* seeVisible(page, '#picker-fallback-banner', 10_000)
          yield* tap('#picker-fallback-banner button')
          yield* seeGone(page, '#picker-fallback-banner')
          yield* seeVisible(page, '#model-picker', 10_000)
          yield* tap('#picker-close')
          yield* seeGone(page, '#model-picker')

          // The folder sheet: the search field, then a folder.
          yield* tap(`${row} [data-project-chip]`)
          yield* seeVisible(page, '[data-project-picker="choose"]', 10_000)
          assert.strictEqual(yield* handleGap('[data-project-picker="choose"]'), gap, 'the folder sheet keeps the same room')
          yield* tap('[data-project-picker="choose"] input')
          yield* seeVisible(page, `[data-folder-option="pick:${project}"]`, 10_000)
          yield* tap(`[data-folder-option="pick:${project}"]`)
          yield* seeText(page, `${row} button[data-start-where]`, 'New worktree · main')

          // The where sheet: the branch filter keeps it open, a row chooses.
          yield* tap(`${row} button[data-start-where]`)
          yield* seeVisible(page, '[data-where-refs="remote"]', 10_000)
          assert.strictEqual(yield* handleGap('[id$="-where-popup"]'), gap, 'the where sheet keeps the same room')
          yield* tap('[data-where-refs="remote"]')
          yield* seeVisible(page, '[data-where-refs="remote"][aria-pressed="true"]', 10_000)
          yield* tap('[data-where-refs="local"]')
          yield* seeVisible(page, '[data-where-refs="local"][aria-pressed="true"]', 10_000)
          yield* tap('[data-where-option="mode:folder"]')
          yield* seeText(page, `${row} button[data-start-where]`, 'In the folder')

          // The machine sheet: Add a machine… closes it for the form it opens, and the same tap closes nothing of that.
          yield* tap('[data-start-host]')
          yield* seeVisible(page, '[data-host-option="add-machine"]', 10_000)
          yield* tap('[data-host-option="add-machine"]')
          yield* seeGone(page, '[data-host-option="add-machine"]')
          yield* seeVisible(page, '[data-machine-step]', 10_000)
          yield* tap('[data-machine-step] input')
          yield* seeVisible(page, '[data-machine-step]:not([data-closed])', 10_000)

          // The folder sheet again: Clone a repository… leads to its form.
          yield* Effect.promise(() => page.reload())
          yield* seeVisible(page, `${row} [data-project-chip]`, 20_000)
          yield* tap(`${row} [data-project-chip]`)
          yield* tap('[data-folder-option="clone"]')
          yield* seeGone(page, '[data-project-picker="choose"]:not([data-closed])')
          yield* seeVisible(page, '[data-clone-panel]', 10_000)
          yield* tap('[data-clone-panel] input')
          yield* seeVisible(page, '[data-clone-panel]:not([data-closed])', 10_000)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one served page and git fixtures, on a loaded fleet host.
      150_000,
    )
  })
})
