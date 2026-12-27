import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Clock, Effect, FileSystem, Path } from 'effect'
import { behindCheckout, git, openSession, platform, runPageCommand, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/** Invented changes over nine days: how many days ago, the title and what it tells a person. */
const changes: ReadonlyArray<readonly [number, string, string]> = [
  [8, 'feat(themes)', 'Pick a warm theme in Settings.'],
  [8, 'fix(cli)', '`notre threads list` keeps its columns in a narrow terminal.'],
  [7, 'feat(memory)', 'Search your notes by the thread that wrote them.'],
  [7, 'fix(threads)', 'A renamed thread keeps its place in the list.'],
  [6, 'feat(usage)', 'See what each account spent this week.'],
  [6, 'fix(usage)', 'The month total no longer counts a run twice.'],
  [6, 'fix(web)', 'Tooltips stay inside the window.'],
  [5, 'feat(runs)', 'Stop a run from its row.'],
  [5, 'feat(threads)', 'Pin a thread to keep it on top.'],
  [5, 'fix(threads)', 'Drafts survive a reload.'],
  [4, 'feat(automations)', 'Give an automation its own account.'],
  [3, 'feat(threads)', 'Quote one line of an answer in your reply.'],
  [3, 'fix(threads)', 'Long code blocks scroll on their own.'],
  [3, 'fix(memory)', 'A note opens at the line you searched for.'],
  [3, 'fix(artifacts)', 'Pictures open at their real size.'],
  [2, 'feat(reviews)', 'Approve a change from the diff.'],
  [2, 'fix(reviews)', 'Comments stay on their line after an edit.'],
  [1, 'feat(threads)', 'Drag a file into the message box to attach it.'],
  [1, 'fix(threads)', 'The unread line stays where you left it.'],
  [1, 'fix(threads)', '`Esc` closes the search and gives the focus back.'],
  [1, 'feat(memory)', 'Filter notes by kind.'],
  [1, 'fix(memory)', 'Deleted notes leave the count.'],
  [1, 'fix(ai-accounts)', 'An expired sign-in says which account to renew.'],
  [0, 'feat(threads)', 'Jump to the next unread thread with `J`.'],
  [0, 'fix(threads)', 'Sending twice no longer posts the message twice.'],
  [0, 'feat(runs)', 'Open a run at its turn in the thread.'],
  [0, 'fix(runs)', 'A stopped run says who stopped it.'],
  [0, 'feat(memory)', 'Merge two notes that say the same thing.'],
  [
    0,
    'feat(automations)',
    'An automation that fails three times in a row pauses itself, tells you in the inbox which step failed and with what message, and starts again from that step when you press Resume, so the work done before the failure is never repeated.',
  ],
  [0, 'fix(web)', 'Panels show their last content while they load.'],
]

const dark = { colorScheme: 'dark' } as const
const sizes: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 1000 },
  { name: 'desktop-dark', width: 1280, height: 1000, ...dark },
  { name: 'panel', width: 1280, height: 1000 },
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'phone-dark', width: 390, height: 844, touch: true, ...dark },
]

describe('What’s new over nine days', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists the installed changes by day and by week, and clears what a person saw',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const now = yield* Clock.currentTimeMillis
          const checkout = yield* behindCheckout(
            changes.map(([daysAgo, title, text], index) => ({
              message: `${title}: change ${index}\n\nChangelog: ${text}`,
              at: now - daysAgo * 86_400_000 - (changes.length - index) * 1_000,
            })),
          )
          yield* git(checkout, 'merge', '--ff-only', 'origin/main')
          const read = yield* git(checkout, 'rev-parse', `HEAD~${changes.filter(([daysAgo]) => daysAgo < 2).length}`)
          // The invented changes alone: no plugin's own notes, and the empty case reads a checkout that says nothing.
          const notes = yield* fs.makeTempDirectoryScoped()
          const bare = yield* behindCheckout([])
          const { open, home, invoke, paths } = yield* openSession('[]', {
            artifacts: path.resolve(import.meta.dirname, '../artifacts'),
            env: { NOTRECODE_WHATS_NEW_DIR: notes },
          })
          yield* fs.makeDirectory(path.join(paths.artifacts, 'news'), { recursive: true })
          const show = (size: Viewport) =>
            Effect.gen(function* () {
              const page = yield* open(size)
              yield* runPageCommand({ page, command: 'page.panel.open', input: { kind: 'whats-new' } })
              yield* seeVisible(page, '#whats-new-panel')
              if (size.name === 'panel')
                yield* Effect.promise(() =>
                  page.locator('#whats-new-panel').evaluate(node => {
                    // The pane is the nearest element the panel's own width conditions measure.
                    let pane = node.parentElement
                    while (pane !== null && getComputedStyle(pane).containerType === 'normal') pane = pane.parentElement
                    if (pane === null) throw new Error('no pane around the panel')
                    pane.style.flex = 'none'
                    pane.style.width = '520px'
                  }),
                )
              yield* Effect.promise(() => page.locator('[data-whats-new-loading]').waitFor({ state: 'detached' }))

              return page
            })

          /** The pointer and the focus leave the controls: the picture shows them at rest. */
          const rest = (page: Page) =>
            Effect.promise(async () => {
              await page.mouse.move(0, 0)
              await page.evaluate(() => {
                if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
              })
            })

          /** The panel over one repository, read up to one of its revisions. */
          const runs = Effect.fn('news runs')(function* (repository: string, through: string) {
            yield* invoke('plugins.configure', { id: 'plugin-manager', config: { updates: { checkout: repository } } })
            yield* fs.writeFileString(
              path.join(home, 'whats-new.json'),
              JSON.stringify({ whatsNewVersion: 1, participants: { local: {} }, builds: { local: through } }),
            )
          })
          yield* runs(bare, yield* git(bare, 'rev-parse', 'HEAD'))
          const empty = yield* show({ name: 'empty', width: 1280, height: 1000 })
          yield* seeVisible(empty, '#whats-new-empty')
          yield* paths.shoot(empty, 'news/empty.png')

          for (const size of sizes) {
            // Each size starts with the same unread changes: the page before it cleared what it showed.
            yield* runs(checkout, read)
            const page = yield* show(size)
            yield* seeVisible(page, '#whats-new-panel [data-news-section]:first-child')
            yield* paths.shoot(page, `news/day-${size.name}.png`)
            yield* Effect.promise(() => page.locator('[data-segment="week"]').click())
            yield* Effect.promise(() => page.locator('[data-segment="week"][aria-pressed="true"]').waitFor())
            yield* rest(page)
            yield* paths.shoot(page, `news/week-${size.name}.png`)
            // What it saw is written while it is open: a late write would mark the next page's lines read.
            yield* Effect.promise(() => page.close())
          }
          const done = yield* show({ name: 'read', width: 1280, height: 1000 })
          yield* Effect.promise(() => done.locator('[data-action="mark-all"]').click())
          yield* Effect.promise(() => done.locator('[data-change][data-unread]').first().waitFor({ state: 'detached' }))
          yield* rest(done)
          yield* paths.shoot(done, 'news/read.png')

          yield* runs(checkout, read)
          const page = yield* show({ name: 'reader', width: 390, height: 844, touch: true })
          yield* seeVisible(page, '#whats-new-panel [data-news-section]:first-child')
          assert.isAbove(yield* Effect.promise(() => page.locator('[data-change]').count()), 20)
          // The first line was on screen long enough to read: its dot clears by itself.
          const first = page.locator('[data-change]').first()
          yield* Effect.promise(() => first.and(page.locator(':not([data-unread])')).waitFor())
        }),
      // One scratch server and seven browser sessions.
      180_000,
    )
  })
})
