import { assert, describe, it } from '@effect/vitest'
import { jj, runChild } from '@notrecode/kernel-test/child'
import type { Locator, Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { openSession, paletteRow, platform, pressKey, seeAttached, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The pictures of the row's own actions and of a selection, taken on a repository that is read and never written, so two
 * runs over the same code start from the same rows in the same order at the same scroll (`plans/work/revision-actions.md`).
 *
 * One run photographs what the panel offers at the time the picture is taken: the bar over a row, the bar over a
 * selection, the selection the guard refuses, the confirmation, and a phone's menu. The same file ran against the panel
 * before the feature (the "before" set) prints what stood there instead, with no branch of its own.
 *
 * Shots under `plugins/workspace/artifacts/vcs-history/r2/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: '1280-light', width: 1280, height: 900 },
  { name: '1280-dark', width: 1280, height: 900, colorScheme: 'dark' },
  { name: '390-light', width: 390, height: 844, touch: true },
]

/** The scratch project the pictures show: a trunk on a remote, two open revisions, and a second workspace on the trunk. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vcs-shots-' })
  const project = path.join(parent, 'Atlas')
  const remote = path.join(parent, 'remote.git')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* runChild({ command: 'git', args: ['init', '--bare', '-b', 'main', remote], cwd: parent })
  yield* jj({ args: ['git', 'init'], cwd: project })
  // jj warns about a missing name and email on every new commit, and the panel prints that warning in its notice: the
  // picture needs a repository nobody complains about.
  yield* jj({ args: ['config', 'set', '--repo', 'user.name', 'Notrecode Test'], cwd: project })
  yield* jj({ args: ['config', 'set', '--repo', 'user.email', 'test@example.com'], cwd: project })
  const commit = (message: string) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(path.join(project, `${message.replace(/[^a-z]+/gu, '-')}.txt`), `${message}\n`)
      yield* jj({ args: ['describe', '-m', message], cwd: project })
      yield* jj({ args: ['new'], cwd: project })
    })
  yield* commit('chore: the project readme')
  yield* commit('feat(graph): lanes that turn once')
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@-'], cwd: project })
  yield* jj({ args: ['git', 'remote', 'add', 'origin', remote], cwd: project })
  yield* jj({ args: ['git', 'export'], cwd: project })
  const store = (yield* fs.readFileString(path.join(project, '.jj', 'repo', 'store', 'git_target'))).trim()
  const objects = path.join(path.resolve(project, '.jj', 'repo', 'store', store), 'objects')
  yield* fs.writeFileString(path.join(remote, 'objects', 'info', 'alternates'), `${objects}\n`)
  const trunk = yield* jj({ args: ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], cwd: project })
  const remoteRef = yield* runChild({ command: 'git', args: ['--git-dir', remote, 'update-ref', 'refs/heads/main', trunk], cwd: project })
  assert.strictEqual(remoteRef.exitCode, 0, remoteRef.stderr)
  yield* jj({ args: ['git', 'fetch', '--remote', 'origin'], cwd: project })
  // Two open revisions above the trunk, each on its own bookmark so the work view lists them.
  yield* jj({ args: ['new', 'main', '-m', 'docs(plans): the history panel'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'PLAN.md'), 'plan\n')
  yield* jj({ args: ['bookmark', 'create', 'the-plan', '-r', '@'], cwd: project })
  yield* jj({ args: ['new', 'main', '-m', 'fix(list): keep rows one line'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'row.ts'), 'row\n')
  yield* jj({ args: ['bookmark', 'create', 'the-row', '-r', '@'], cwd: project })
  yield* jj({ args: ['new', 'main'], cwd: project })
  // A second workspace whose working copy sits on the trunk: the guard refuses that row, and the menu must say why.
  yield* jj({ args: ['workspace', 'add', '--name', 'web-ux', '-r', 'main', path.join(parent, 'web-ux')], cwd: project })

  return project
})

const graphPanel = '#vcs-history-panel[data-vcs="jj"]'

/** A row by the text of its description. */
const rowOf = (panel: Locator, text: string) => panel.locator('[data-vcs-revision]', { hasText: text }).first()

describe('VCS revision actions, in pictures', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the same rows at the same scroll, with whatever the panel offers over them',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* makeProject
          const { paths, openAt } = yield* openSession('[]', {
            devArgs: ['--project', project],
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
          })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* fs.makeDirectory(path.join(paths.artifacts, 'vcs-history', 'r2'), { recursive: true })

          for (const viewport of viewports) {
            const page = yield* openAt(viewport, '/')
            yield* seeAttached(page, '#connection[data-status="connected"]')
            const phone = viewport.width < 768
            yield* paletteRow({ page, query: 'Open VCS graph', value: 'action:panel.open:vcs-history' })
            yield* seeVisible(page, `${graphPanel} [data-vcs-rows]`, 60_000)
            const panel = page.locator(graphPanel).first()
            if (!phone) {
              // The reference graph's ~630 px dock, without resizing the browser viewport.
              const splitter = page.getByRole('separator', { name: 'Resize the left sidebar' })
              for (let step = 0; step < 6; step += 1) yield* Effect.promise(() => splitter.press('Shift+ArrowRight'))
              assert.isAtLeast(yield* Effect.promise(() => panel.evaluate(node => node.getBoundingClientRect().width)), 600)
            }
            // The trunk, the two open revisions and this checkout's own working copy, in the view's own order.
            const plan = rowOf(panel, 'docs(plans): the history panel')
            const trunk = panel.locator('[data-vcs-revision]:has([data-bookmark="main"])').first()
            yield* seeAttached(page, `${graphPanel} [data-vcs-revision]:has-text("docs(plans): the history panel")`)
            yield* seeAttached(page, `${graphPanel} [data-vcs-revision]:has([data-bookmark="main"])`)
            yield* noPointer(page)
            yield* paths.shoot(page, `vcs-history/r2/${viewport.name}-00-rows.png`)

            if (phone) {
              // No hover on a phone: the menu is the way in, and it names the reason it dims a verb. The trunk is reached
              // through the landmark menu first, as the panel's own test does, so the row the press lands on is the one
              // already open: a right click on another row opens that row and takes the menu with it.
              yield* Effect.promise(async () => {
                await panel.locator('[data-vcs-target]').click()
                await page.locator('[data-vcs-landmark="trunk"]').click()
                await page.locator('[data-vcs-landmark="trunk"]').waitFor({ state: 'hidden', timeout: 5_000 })
              })
              const opened = panel.locator('[data-vcs-revision] > button[aria-selected="true"]').first()
              yield* Effect.promise(() => opened.click({ button: 'right' }))
              yield* seeVisible(page, '[data-vcs-row-menu]:not([data-vcs-row-menu=""])', 10_000)
              yield* paths.shoot(page, `vcs-history/r2/${viewport.name}-05-menu-reason.png`)
              yield* pressKey(page, 'Escape')
              yield* Effect.promise(() => page.locator('[data-vcs-row-menu]:not([data-vcs-row-menu=""])').waitFor({ state: 'detached', timeout: 5_000 }))
            } else {
              // The pointer on a row: whatever the panel offers over it.
              yield* Effect.promise(() => plan.locator(':scope > button').hover())
              yield* paths.shoot(page, `vcs-history/r2/${viewport.name}-01-hover.png`)
              yield* Effect.promise(() => plan.locator(':scope > button').click({ modifiers: ['Meta'] }))
              yield* Effect.promise(() =>
                rowOf(panel, 'fix(list): keep rows one line')
                  .locator(':scope > button')
                  .click({ modifiers: ['Meta'] }),
              )
              const bar = panel.locator('[data-vcs-marks]')
              if ((yield* Effect.promise(() => bar.count())) > 0) {
                yield* seeVisible(page, `${graphPanel} [data-vcs-marks]`, 5_000)
                yield* paths.shoot(page, `vcs-history/r2/${viewport.name}-02-marks.png`)
                // A revision on the trunk may not be rewritten: the bar counts it and says why it offers no verb.
                yield* Effect.promise(() => trunk.locator(':scope > button').click({ modifiers: ['Meta'] }))
                yield* paths.shoot(page, `vcs-history/r2/${viewport.name}-03-refused.png`)
                yield* Effect.promise(() => trunk.locator(':scope > button').click({ modifiers: ['Meta'] }))
                const verb = panel.locator('[data-vcs-marks-action="abandon"]')
                if ((yield* Effect.promise(() => verb.count())) > 0) {
                  yield* Effect.promise(() => verb.click())
                  yield* seeVisible(page, `${graphPanel} [data-vcs-confirm-abandon-set]`, 5_000)
                  yield* paths.shoot(page, `vcs-history/r2/${viewport.name}-04-confirm.png`)
                  yield* Effect.promise(() => panel.locator('[data-vcs-action="cancel-abandon-set"]').click())
                  yield* Effect.promise(() => panel.locator('[data-vcs-marks-action="clear"]').click())
                }
              }
              yield* noPointer(page)
            }
            yield* Effect.promise(() => page.close())
          }
        }).pipe(Effect.scoped),
      300_000,
    )
  })
})

/** The pointer off the list and the focus off every row, so no capture carries a hover or a focus ring by accident. */
const noPointer = (page: Page) =>
  Effect.promise(async () => {
    await page.mouse.move(400, 800)
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined))
  })
