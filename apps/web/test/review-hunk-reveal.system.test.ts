import { assert, describe, it } from '@effect/vitest'
import type { Locator, Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { invokeOperation, jj } from '@maocode/kernel-test/child'
import { fill, openSession, openThreads, platform, pressKey, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * `n` and `N` on the real app, in the Review island: the keys move the active hunk, and the active hunk's header is
 * brought inside the lane the panel scrolls in — that panel's lane, not the window's, and never the Review panel beside
 * it. The fixture is one file whose two hunks sit more than a viewport apart at both densities (a 100-line file edited
 * six lines in and five lines from the end), so a key that only changed `data-active` leaves the header it named off
 * screen.
 *
 * The keys are not a navigation away from the panel: the element that received the keydown keeps the focus, so the next
 * `n` reaches the same island, and typing in the comment editor stays typing (`editable` short-circuits the section).
 * Screenshots under `apps/web/artifacts/g2-review-hunks/` with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'desktop', width: 1280, height: 800 },
]

/** One scripted turn: the agent loop answers, and nothing in it touches the workspace's files. */
const script = JSON.stringify([{ text: ['Nothing to run here.'] }])
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** The base's file: 100 lines, so an edit near each end cannot merge into one hunk. */
const baseFile = `${Array.from({ length: 100 }, (_, index) => `line ${String(index + 1).padStart(3, '0')}`).join('\n')}\n`
/**
 * The same file in the workspace: lines 2 to 30 change, and line 90 too. Two hunks, and the first is itself taller than
 * the lane a pane scrolls in (64 rows of deletions and additions at 390 px), so the second header starts below the fold.
 */
const editedFile = baseFile
  .split('\n')
  .map((line, index) => {
    const number = index + 1
    if (number >= 2 && number <= 30) return `${line} edited`
    return number === 90 ? `${line} end` : line
  })
  .join('\n')

const baseFiles = { 'app.ts': baseFile, 'notes.txt': 'a note\n' } satisfies Record<string, string>

/** A real JJ repository with a `main` bookmark on its base revision and an empty working copy on top. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-hunk-reveal-' })
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* jj({ args: ['git', 'init'], cwd: project })
  for (const [file, text] of Object.entries(baseFiles)) {
    yield* fs.makeDirectory(path.dirname(path.join(project, file)), { recursive: true })
    yield* fs.writeFileString(path.join(project, file), text)
  }
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })
  return project
})

const Created = Schema.Struct({ id: Schema.String })
const CreatedWorkspace = Schema.Struct({ path: Schema.String })

/** The dev server's door as the page's own connection calls it, for the fixture writes below. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/** The fixture, through the app's own operations: a thread on the scratch project and the edit that makes two hunks. */
const fixture = (options: { readonly page: Page; readonly project: string; readonly title: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const call = yield* door(options.page)
    const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)
    const thread = (yield* decode(Created, yield* call('threads.create', { title: options.title, project: options.project }))).id
    // Its first message: a thread nothing was sent in is an empty draft, folded away from the list's sections (3043c8cd9).
    yield* call('messages.send', { thread, parts: [{ _tag: 'Text', text: options.title }] })
    const workspace = (yield* decode(CreatedWorkspace, yield* call('workspaces.create', { thread, project: options.project }))).path
    yield* fs.writeFileString(path.join(workspace, 'app.ts'), editedFile)
    return { thread, workspace }
  })

/**
 * Opens the palette by keyboard, types `query` and clicks the Review row once it is drawn. The row is named by its
 * key, not its text: since the Review panel moved into the reviews plugin (90bd08cb5) its "Open Review" row sits after
 * the plugin's "Open Reviews" (the pending-reviews list), which the same words also match.
 */
const openFromPalette = (page: Page, query: string) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', query)
    yield* Effect.promise(async () => {
      const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:review"]', { hasText: query })
      await row.waitFor({ timeout: 0 })
      await row.click()
    })
  })

/** Opens the fixture's thread from the list: a phone shows the list from the switcher's Threads tab first. */
const openThread = (page: Page, viewport: Viewport, threadTitle: string) =>
  Effect.gen(function* () {
    yield* openThreads(page, viewport)
    yield* Effect.promise(() => page.locator('#threads li[data-thread]', { hasText: threadTitle }).first().waitFor({ timeout: 0 }))
    yield* Effect.promise(() => page.locator('#threads li[data-thread] button', { hasText: threadTitle }).first().click())
    yield* seeText(page, '#thread-title', threadTitle)
  })

const clickSelector = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** The captures live in their own directory: created on the one run that writes pictures, so a test run writes no files. */
const prepareArtifacts = (paths: { readonly artifacts: string }) =>
  Effect.gen(function* () {
    if (globalThis.process?.env.MAOCODE_SCREENSHOTS !== '1') return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(paths.artifacts, 'g2-review-hunks'), { recursive: true })
  })

/** One hunk's header, and where it sits in the lane that scrolls. */
interface HunkPlace {
  readonly index: number
  readonly active: boolean
  readonly top: number
  readonly bottom: number
}

/** What one Review pane looks like from the outside: its lane, the hunks' headers, and who holds the focus. */
interface RevealState {
  /** The nearest ancestor that scrolls vertically — the scene of a reveal; `null` when nothing overflows. */
  readonly lane: { readonly top: number; readonly bottom: number; readonly scrollTop: number } | null
  readonly hunks: ReadonlyArray<HunkPlace>
  /** The page itself: a keyboard step never scrolls these. */
  readonly windowScroll: number
  readonly rootScroll: number
  /** True when the element that received the keydown still holds the focus. */
  readonly focusOnHunks: boolean
  /** True when the focus is anywhere inside this pane — the next `n` reaches this island, not the other one. */
  readonly focusInPane: boolean
}

/**
 * Reads one pane: the lane its hunks scroll in is the nearest ancestor whose `overflow-y` scrolls it, so the numbers come
 * from the panel that owns the key, whichever dock holds it (`review-panel.system.test.ts` measures boxes the same way).
 */
const revealState = (pane: Locator): Effect.Effect<RevealState> =>
  Effect.promise(() =>
    pane.first().evaluate(element => {
      const hunks = element.querySelector('[data-review-hunks]')
      if (hunks === null) throw new Error('the pane draws no [data-review-hunks]')
      let lane: HTMLElement | null = null
      for (let node = hunks.parentElement; node !== null; node = node.parentElement) {
        if (!(node instanceof HTMLElement)) continue
        const overflowY = getComputedStyle(node).overflowY
        if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
          lane = node
          break
        }
      }
      const place = (hunk: Element): HunkPlace => {
        const header = hunk.firstElementChild ?? hunk
        const box = header.getBoundingClientRect()
        return {
          index: Number(hunk.getAttribute('data-hunk')),
          active: hunk.getAttribute('data-active') === 'true',
          top: box.top,
          bottom: box.bottom,
        }
      }
      return {
        lane: lane === null ? null : { top: lane.getBoundingClientRect().top, bottom: lane.getBoundingClientRect().bottom, scrollTop: lane.scrollTop },
        hunks: [...hunks.querySelectorAll('[data-hunk]')].map(place),
        windowScroll: globalThis.scrollY,
        rootScroll: document.scrollingElement?.scrollTop ?? 0,
        focusOnHunks: document.activeElement === hunks,
        focusInPane: element.contains(document.activeElement),
      }
    }),
  )

/**
 * Waits until the pane's lane shows the active hunk's header whole. The reveal is a scroll, and a scroll lands after the
 * render that changed `data-active`, so this waits on the settled layout (Playwright polls the document) instead of on a
 * timer; a reveal that never comes fails here by name.
 */
const seeRevealed = (page: Page, pane: Locator) =>
  Effect.gen(function* () {
    const handle = yield* Effect.promise(() => pane.first().elementHandle())
    if (handle === null) return yield* Effect.die(new Error('the pane is not drawn'))
    yield* Effect.promise(() =>
      page.waitForFunction(
        element => {
          const hunks = element.querySelector('[data-review-hunks]')
          const header = hunks?.querySelector('[data-hunk][data-active="true"]')?.firstElementChild ?? null
          if (header === null) return false
          let lane: HTMLElement | null = null
          for (let node = hunks?.parentElement ?? null; node !== null; node = node.parentElement) {
            if (!(node instanceof HTMLElement)) continue
            const overflowY = getComputedStyle(node).overflowY
            if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
              lane = node
              break
            }
          }
          if (lane === null) return false
          const laneBox = lane.getBoundingClientRect()
          const box = header.getBoundingClientRect()
          return box.top >= laneBox.top - 1 && box.bottom <= laneBox.bottom + 1
        },
        handle,
        { timeout: 5_000 },
      ),
    )
  })

/** The active hunk as the pane draws it: exactly one, by index. */
const activeOf = (state: RevealState): HunkPlace => {
  const active = state.hunks.filter(hunk => hunk.active)
  assert.strictEqual(active.length, 1, 'one hunk is active at a time')
  const [hunk] = active
  if (hunk === undefined) throw new Error('no active hunk')
  return hunk
}

/** Asserts a header is inside the lane's visible box: the reveal the keys owe, within a pixel of rounding. */
const seeInside = (state: RevealState, hunk: HunkPlace, what: string) => {
  const lane = state.lane
  assert.isNotNull(lane, `${what}: the pane scrolls in a lane`)
  if (lane === null) return
  assert.isAtLeast(hunk.top, lane.top - 1, `${what}: the active hunk's header starts inside the lane (${hunk.top} vs ${lane.top})`)
  assert.isAtMost(hunk.bottom, lane.bottom + 1, `${what}: the active hunk's header ends inside the lane (${hunk.bottom} vs ${lane.bottom})`)
}

describe('web: review hunk keys reveal the hunk', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'n scrolls the second hunk’s header into the panel’s own lane and N brings the first back, with the focus kept',
      () =>
        Effect.gen(function* () {
          const project = yield* makeProject
          const { paths, open, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })
          yield* prepareArtifacts(paths)

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const pane = page.locator('[data-review-panel]').first()
            const shoot = (name: string) => paths.shoot(page, `g2-review-hunks/${viewport.name}-${name}.png`)
            const title = `Hunk reveal (${viewport.name})`
            yield* fixture({ page, project, title })
            yield* openThread(page, viewport, title)
            yield* openFromPalette(page, 'Open Review')
            yield* seeAttached(page, '[data-review-panel]')
            yield* clickSelector(page, '[data-file="app.ts"]')
            yield* seeAttached(page, '[data-review-diff="app.ts"]')
            yield* seeAttached(page, '[data-hunk="1"]')

            // The two hunks are further apart than the lane is tall: a reveal is a scroll, and a missing one shows.
            const start = yield* revealState(pane)
            const lane = start.lane
            assert.isNotNull(lane, 'the review pane scrolls inside its own lane')
            if (lane === null) return yield* Effect.die(new Error('no lane'))
            const first = start.hunks.find(hunk => hunk.index === 0)
            const second = start.hunks.find(hunk => hunk.index === 1)
            assert.isDefined(first, 'the file draws its first hunk')
            assert.isDefined(second, 'the file draws its second hunk')
            if (first === undefined || second === undefined) return yield* Effect.die(new Error('no hunks'))
            assert.isAbove(second.top - first.top, lane.bottom - lane.top, 'the second hunk starts more than a viewport below the first')

            // Load alone never jumps: the panel draws at the top of its lane, with the first hunk active.
            assert.strictEqual(activeOf(start).index, 0, 'the first hunk is active before any key')
            assert.strictEqual(start.lane?.scrollTop, 0, 'loading the panel does not scroll its lane')
            assert.strictEqual(start.windowScroll, 0, 'loading the panel does not scroll the page')
            yield* shoot('01-first-hunk')

            // `n` is the panel's key: the hunks take the focus, as a reviewer clicking the diff would leave it.
            yield* Effect.promise(() => page.locator('[data-review-panel] [data-review-hunks]').first().focus())
            const focused = yield* revealState(pane)
            assert.isTrue(focused.focusOnHunks, 'the hunks hold the focus before the key')
            const before = focused.lane?.scrollTop ?? 0
            yield* pressKey(page, 'n')
            yield* seeAttached(page, '[data-hunk="1"][data-active="true"]')
            yield* seeRevealed(page, pane)
            const forward = yield* revealState(pane)
            assert.strictEqual(activeOf(forward).index, 1, 'n moves to the second hunk')
            assert.isAbove(forward.lane?.scrollTop ?? 0, before, 'n scrolls the pane’s lane')
            seeInside(forward, activeOf(forward), 'after n')
            assert.isTrue(forward.focusOnHunks, 'the key receiver keeps the focus: the next n is still the panel’s')
            assert.strictEqual(forward.windowScroll, 0, 'n never scrolls the window')
            assert.strictEqual(forward.rootScroll, 0, 'n never scrolls the page’s root')
            yield* shoot('02-second-hunk')

            // `N` goes back: the first hunk's header is revealed again, and the lane moves up, not to a different lane.
            yield* pressKey(page, 'Shift+N')
            yield* seeAttached(page, '[data-hunk="0"][data-active="true"]')
            yield* seeRevealed(page, pane)
            const back = yield* revealState(pane)
            assert.strictEqual(activeOf(back).index, 0, 'N moves back to the first hunk')
            assert.isBelow(back.lane?.scrollTop ?? 0, forward.lane?.scrollTop ?? 0, 'N scrolls the same lane up')
            seeInside(back, activeOf(back), 'after N')
            assert.isTrue(back.focusOnHunks, 'the focus stays on the key receiver after N')
            assert.strictEqual(back.windowScroll, 0, 'N never scrolls the window')

            // A comment editor owns the letters it is given: `n` while a line comment is being typed is a letter.
            yield* clickSelector(page, `[data-review-diff="app.ts"] [data-kind="add"]`)
            yield* seeAttached(page, '[data-review-editor]')
            yield* fill(page, '#review-line-comment', 'n')
            yield* Effect.promise(() => page.locator('#review-line-comment').press('n'))
            const typing = yield* revealState(pane)
            assert.strictEqual(activeOf(typing).index, 0, 'typing n in the comment editor does not walk the hunks')
            yield* clickSelector(page, '#review-line-comment-cancel')

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: the reveal scrolls a lane and nothing else')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, creates a JJ repository and a thread workspace, then walks
      // both densities: measured ~60 s.
      240_000,
    )

    it.effect(
      'a key in one Review pane scrolls that pane’s lane and leaves the Review pane beside it where it was',
      () =>
        Effect.gen(function* () {
          const project = yield* makeProject
          const { paths, open, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })
          yield* prepareArtifacts(paths)
          const viewport = viewports[1]
          if (viewport === undefined) return yield* Effect.die(new Error('no wide viewport'))
          const page = yield* open(viewport)
          const shoot = (name: string) => paths.shoot(page, `g2-review-hunks/desktop-${name}.png`)
          const titles = ['Hunk reveal (left pane)', 'Hunk reveal (right pane)'] as const
          for (const title of titles) yield* fixture({ page, project, title })

          // Two Review panels: the same view twice, side by side. Review keeps one tab per thread (90bd08cb5 made it a
          // panel kind keyed by its threadId), so each pane shows its own thread's change set, both with the same file.
          // The first moves into its own group; the second opens beside it from the other thread.
          yield* openThread(page, viewport, titles[0])
          yield* openFromPalette(page, 'Open Review')
          yield* seeAttached(page, '[data-review-panel]')
          yield* clickSelector(page, '[data-wb-center] [data-wb-menu]')
          yield* clickSelector(page, '[data-wb-center] [data-wb-action="splitRight"]')
          // Back to the left group, which still holds the first thread's tab: what opens next lands there.
          yield* Effect.promise(() => page.locator('[data-wb-tab]', { hasText: titles[0] }).first().click())
          yield* openThread(page, viewport, titles[1])
          yield* openFromPalette(page, 'Open Review')
          yield* Effect.promise(() => page.locator('[data-review-panel]').nth(1).waitFor({ state: 'attached', timeout: 15_000 }))

          const panes = page.locator('[data-review-panel]')
          assert.strictEqual(yield* Effect.promise(() => panes.count()), 2, 'both Review panes are drawn')
          for (const index of [0, 1]) {
            const file = panes.nth(index).locator('[data-file="app.ts"]')
            yield* Effect.promise(() => file.click())
          }
          yield* Effect.promise(() => panes.nth(0).locator('[data-hunk="1"]').waitFor({ state: 'attached', timeout: 15_000 }))
          yield* Effect.promise(() => panes.nth(1).locator('[data-hunk="1"]').waitFor({ state: 'attached', timeout: 15_000 }))
          yield* shoot('01-two-panes')

          // The keys belong to the pane that holds the focus; the other pane's lane keeps its own place.
          const beforeLeft = yield* revealState(panes.nth(0))
          const beforeRight = yield* revealState(panes.nth(1))
          yield* Effect.promise(() => panes.nth(0).locator('[data-review-hunks]').focus())
          yield* pressKey(page, 'n')
          yield* Effect.promise(() => panes.nth(0).locator('[data-hunk="1"][data-active="true"]').waitFor({ state: 'attached', timeout: 15_000 }))
          yield* seeRevealed(page, panes.nth(0))
          const afterLeft = yield* revealState(panes.nth(0))
          const afterRight = yield* revealState(panes.nth(1))

          assert.strictEqual(activeOf(afterLeft).index, 1, 'the focused pane walks its own hunks')
          assert.isAbove(afterLeft.lane?.scrollTop ?? 0, 0, 'the focused pane scrolls its lane')
          seeInside(afterLeft, activeOf(afterLeft), 'the focused pane')
          assert.strictEqual(activeOf(afterRight).index, 0, 'the pane beside it did not move')
          assert.strictEqual(afterRight.lane?.scrollTop ?? 0, beforeRight.lane?.scrollTop ?? 0, 'the pane beside it did not scroll')
          assert.isAbove((beforeLeft.hunks[1]?.top ?? 0) - (beforeLeft.hunks[0]?.top ?? 0), 0, 'the first pane draws its hunks')
          assert.strictEqual(afterLeft.windowScroll, 0, 'the reveal never scrolls the window')
          yield* shoot('02-left-pane')

          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors: two panes keep their own lanes')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium and draws two Review panes side by side: measured ~40 s.
      180_000,
    )
  })
})
