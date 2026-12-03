import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's slash menu, on the composer card: a draft that starts with `/` lists the installation's skills (`skills.list`),
 * and a pick writes `/<name> `, which loads the skill into the turn (`plugins/agent-loop/test/slash-skill.test.ts`).
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const menu = '[role="listbox"][aria-label="Mentions"]'

describe('web: the slash menu', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists the skills a typed `/` names on the card and writes the picked one',
      () =>
        Effect.gen(function* () {
          const { open, home, pageErrors, paths } = yield* openSession('[]')
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const folder = path.join(home, 'skills', 'release-notes')
          yield* fs.makeDirectory(folder, { recursive: true })
          yield* fs.writeFileString(path.join(folder, 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes by area.\n---\nGroup by area.\n')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* fill(page, '#message-draft', '/rel')
            yield* seeText(page, menu, '/release-notes')
            yield* seeText(page, menu, 'Write release notes by area.')
            // The list sits on the card, as wide as it, and follows it while the page above settles.
            yield* Effect.promise(() =>
              page.waitForFunction(
                selector => {
                  const card = document.querySelector('[data-part="composer-card"]')?.getBoundingClientRect()
                  const list = document.querySelector(selector)?.getBoundingClientRect()
                  return card !== undefined && list !== undefined && Math.abs(card.width - list.width) <= 2 && Math.abs(list.bottom - card.top) <= 8
                },
                menu,
                { timeout: 5_000 },
              ),
            )
            yield* paths.shoot(page, `web-thread-ux/slash-menu-${viewport.name}.png`)
            yield* press(page, '#message-draft', 'Enter')
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('#message-draft')?.value === '/release-notes ', null, { timeout: 5_000 }),
            )
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 5_000 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium at two viewports.
      90_000,
    )
  })
})
