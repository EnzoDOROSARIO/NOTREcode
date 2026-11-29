import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { invokeOperation, jj } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeText, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The Workspaces row's design (W15, the plan's "Surface Integrate only for owned work"): on a phone's 390 px a row is
 * one calm line — its workspace's name, the base and the count above it — with one filled verb for the row that holds a
 * revision above its base, a quiet Diff, the Details fold one press away, and Remove last under the row's `⋯`. A deeply
 * nested workspace path unwraps inside that fold instead of panning the page. Real JJ repositories, two threads, one
 * workspace each (one edited), no provider keys: the scripted model answers and nothing else runs.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify([{ text: ['Nothing to run here.'] }])
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
const phone = (viewport: Viewport) => viewport.width < 768

/** A real JJ repository, deep enough that a workspace path is longer than a phone's row. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workspaces-design-' })
  const project = path.join(root, 'projects', 'a-quite-long-project-directory-name', 'another-deeply-named-folder', 'maocode')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'notes.txt'), 'hello world\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })
  return project
})

const Created = Schema.Struct({ id: Schema.String })
const CreatedWorkspace = Schema.Struct({ path: Schema.String })

/** One text file of the changed workspace: the revision above its base the filled verb is for. */
const writeChange = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(file, 'panel row\n')
  })

/**
 * The fixture, through the app's own operations: two threads on the scratch project, one workspace each, and one edit
 * inside the first so its row holds work while the second is a clean working copy.
 */
const fixture = (options: { readonly page: Page; readonly project: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const server = yield* Effect.promise(() => options.page.locator('meta[name="maocode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => options.page.locator('meta[name="maocode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
    const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)
    const changedThread = (yield* decode(Created, yield* call('threads.create', { title: 'Design: work above base', project: options.project }))).id
    const cleanThread = (yield* decode(Created, yield* call('threads.create', { title: 'Design: clean workspace', project: options.project }))).id
    const changed = yield* decode(CreatedWorkspace, yield* call('workspaces.create', { thread: changedThread, project: options.project }))
    const clean = yield* decode(CreatedWorkspace, yield* call('workspaces.create', { thread: cleanThread, project: options.project }))
    yield* writeChange(path.join(changed.path, 'panel.txt'))
    return { changedThread, cleanThread, changedPath: changed.path, cleanPath: clean.path }
  })

/** Opens the palette by keyboard and runs the row `query` names, waiting for it to arrive. */
const openFromPalette = (page: Page, query: string) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', query)
    yield* Effect.promise(async () => {
      const row = page.locator('#palette-list [role="option"]', { hasText: query }).first()
      await row.waitFor({ timeout: 0 })
      await row.click()
    })
  })

const clickSelector = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())
const seeGone = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).waitFor({ state: 'detached', timeout: 0 }))
const matching = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())

/**
 * How far the row, and the page under it, pan sideways: the row is a wrapper (`minWidth: 0`) whose longest child
 * wraps, so both numbers are 0 at 390 px once the Details fold is open on a long path.
 */
const overflow = (page: Page, row: string) =>
  Effect.promise(() =>
    page.evaluate(selector => {
      const element = document.querySelector(selector)
      return {
        row: element === null ? -1 : element.scrollWidth - element.clientWidth,
        page: document.documentElement.scrollWidth - window.innerWidth,
      }
    }, row),
  )

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

describe('the Workspaces row on the real app', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'fills one verb for the workspace holding work, keeps Remove under the menu, and wraps a long path inside the row at 390 px',
      () =>
        Effect.gen(function* () {
          const project = yield* makeProject
          const { open, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })
          const data = { changedThread: '', cleanThread: '', changedPath: '', cleanPath: '' }

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            if (data.changedThread === '') Object.assign(data, yield* fixture({ page, project }))
            const changed = `[data-workspace="${data.changedThread}"]`
            const clean = `[data-workspace="${data.cleanThread}"]`

            yield* openFromPalette(page, 'Open Workspaces')
            yield* seeAttached(page, '#workspaces-list')
            yield* seeAttached(page, changed)
            yield* seeAttached(page, clean)

            // One filled verb, and only for the row that holds a revision above its base: the clean workspace's own
            // Integrate stays reachable in the quiet treatment instead.
            assert.strictEqual(
              yield* matching(page, `${changed} [data-action="integrate"][data-primary="true"]`),
              1,
              'the changed workspace carries the one filled Integrate',
            )
            assert.strictEqual(
              yield* matching(page, `${clean} [data-action="integrate"][data-primary="true"]`),
              0,
              'a clean workspace draws no filled Integrate',
            )
            assert.strictEqual(yield* matching(page, `${clean} [data-action="integrate"]`), 1, 'its Integrate is still there, quiet')

            // Remove is not a row button: the one overflow holds it, alone and last.
            assert.strictEqual(yield* matching(page, `${changed} [data-action="remove"]`), 0, 'Remove is under the menu, not in the row')
            yield* clickSelector(page, `${changed} [data-action="menu"]`)
            yield* seeVisible(page, '[data-menu-items]')
            const items = yield* Effect.promise(() => page.locator('[data-menu-items] [role="menuitem"]').allInnerTexts())
            assert.deepStrictEqual(items, ['Remove'], 'the overflow holds the one destructive action')
            if (phone(viewport))
              yield* Effect.forEach(['integrate', 'diff', 'details', 'menu'], action => seeTouchTarget(page, `${changed} [data-action="${action}"]`), {
                discard: true,
              })

            // Behind its confirmation, Cancel writes nothing: the row is still listed afterwards.
            yield* clickSelector(page, `${changed} [data-action="remove"]`)
            yield* seeAttached(page, '[data-confirm="remove"]')
            yield* clickSelector(page, '[data-confirm="remove"] [data-action="cancel"]')
            yield* seeGone(page, '[data-confirm="remove"]')
            yield* seeAttached(page, changed)

            // The fold: the whole directory and the raw state, and the row still does not pan on a phone.
            yield* clickSelector(page, `${changed} [data-action="details"]`)
            yield* seeVisible(page, `${changed} [data-details="true"]`)
            yield* seeText(page, `${changed} [data-details="true"]`, data.changedPath)
            yield* seeText(page, `${changed} [data-details="true"]`, 'panel.txt')
            const before = yield* overflow(page, changed)
            assert.isAtMost(before.row, 0, `the row wraps its own path (the row overflows by ${before.row} px)`)
            assert.isAtMost(before.page, 0, `the page does not pan sideways (the page overflows by ${before.page} px)`)

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: the row mounts, reads and writes its own state')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, creates two JJ workspaces and walks them at two viewports:
      // measured ~55 s.
      180_000,
    )
  })
})
