import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { ThreadDiff } from '@maocode/reviews/thread-diff'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { invokeOperation, jj } from '@maocode/kernel-test/child'
import { fill, openSession, openThreads, platform, pressKey, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * The Review island on the real app, on a real change set: a scratch JJ repository whose base holds the files a thread
 * workspace edits — one file with two hunks, one renamed file, one deleted file and one binary — so the panel draws the
 * totals `reviews.threadDiff` reports, the tree with its status letters, the hunks `n`/`N` walk, and the comment a line's
 * input posts back through `reviews.threadDiff`. Screenshots under `apps/web/artifacts/` (desktop 1280 and phone 390)
 * with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** One scripted turn: the agent loop answers, and nothing in it touches the workspace's files. */
const script = JSON.stringify([{ text: ['Nothing to run here.'] }])
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
const titleOf = (viewport: Viewport) => `Review scratch thread (${viewport.name})`
const phone = (viewport: Viewport) => viewport.width < 768

/** The base's copy of the file that gets two hunks: 40 lines, so edits at both ends cannot merge into one hunk. */
const appBase = `${Array.from({ length: 40 }, (_, index) => `line ${String(index + 1).padStart(2, '0')}`).join('\n')}\n`
/** The same file in the workspace: line 2 and line 38 change, which is two hunks with three lines of context each. */
const appEdited = appBase.replace('line 02\n', 'line 02 edited\n').replace('line 38\n', 'line 38 edited\n')
const utilBase = 'export const util = 1\n'
const utilEdited = 'export const util = 2\n'
const oldName = 'the same bytes under another name\n'
const goneBase = 'a file the change set deletes\n'

/** The base files: what the workspace starts from, so the diff has a modification, a rename and a deletion to show. */
const baseFiles = {
  'app.ts': appBase,
  'old-name.txt': oldName,
  'gone.txt': goneBase,
  'src/lib/util.ts': utilBase,
} satisfies Record<string, string>

/** A real JJ repository with a `main` bookmark on its base revision and an empty working copy on top. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-review-' })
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

/** The dev server's door as the page's own connection calls it, for the fixture writes and the assertions below. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/**
 * The fixture, through the app's own operations: a thread on the scratch project and its JJ workspace, then the edits
 * that make the change set — two hunks in `app.ts`, a rename, a deletion, a modified file under `src/lib` and one
 * binary. A failure names the operation that answered instead of letting the panel draw an empty state.
 */
const fixture = (options: { readonly page: Page; readonly project: string; readonly title: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const call = yield* door(options.page)
    const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)
    const thread = (yield* decode(Created, yield* call('threads.create', { title: options.title, project: options.project }))).id
    const workspace = (yield* decode(CreatedWorkspace, yield* call('workspaces.create', { thread, project: options.project }))).path
    yield* fs.writeFileString(path.join(workspace, 'app.ts'), appEdited)
    yield* fs.writeFileString(path.join(workspace, 'src', 'lib', 'util.ts'), utilEdited)
    yield* fs.rename(path.join(workspace, 'old-name.txt'), path.join(workspace, 'renamed.txt'))
    yield* fs.remove(path.join(workspace, 'gone.txt'))
    // A NUL in the first bytes is what both JJ and Git read as "binary": the file has no line to comment on.
    yield* fs.writeFileString(path.join(workspace, 'binary.bin'), '\u0000\u0001binary payload\n')
    return { thread, workspace }
  })

/** Opens the palette by keyboard and clicks the row `query` names, once that row is drawn. */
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

/** Opens the fixture's thread from the list: a phone shows the list from the switcher's Threads tab first. */
const openThread = (page: Page, viewport: Viewport, threadTitle: string) =>
  Effect.gen(function* () {
    yield* openThreads(page, viewport)
    yield* Effect.promise(() => page.locator('#threads li[data-thread]', { hasText: threadTitle }).first().waitFor({ timeout: 0 }))
    yield* Effect.promise(() => page.locator('#threads li[data-thread] button', { hasText: threadTitle }).first().click())
    yield* seeText(page, '#thread-title', threadTitle)
  })

const clickSelector = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

const attribute = (page: Page, selector: string, name: string) => Effect.promise(() => page.locator(selector).first().getAttribute(name))

const visible = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    return box !== null && box.width > 0 && box.height > 0
  })

/** A phone lifts every control to the 44 px touch target (`phone: { minHeight: '44px' }` on the panel's own rows). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
  })

/** `reviews.threadDiff` as the panel reads it: the fixture's change set, decoded by its own contract. */
const readThreadDiff = (page: Page, thread: string) =>
  Effect.gen(function* () {
    const call = yield* door(page)
    const body = yield* call('reviews.threadDiff', { threadId: thread })
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadDiff))(body)
  })

describe('web: review island', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws a thread’s change set: totals, a tree with its status letters, hunks that n and N walk, and a line comment it reads back',
      () =>
        Effect.gen(function* () {
          const project = yield* makeProject
          const { paths, open, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-review-panel-${name}.png`)

            // One thread and workspace per viewport: the tree screenshot shows no comment the other pass posted.
            const { thread } = yield* fixture({ page, project, title: titleOf(viewport) })
            yield* openThread(page, viewport, titleOf(viewport))

            // The panel reads the focused thread's `threadId`: its palette row opens this thread's change set.
            yield* openFromPalette(page, 'Open Review')
            yield* seeAttached(page, '[data-review-panel]')
            yield* seeAttached(page, '[data-review-tree]')

            // What the operation reports is what the panel draws: the same files, letters, totals and base.
            const diff = yield* readThreadDiff(page, thread)
            assert.isAtLeast(diff.files.length, 3, 'the change set holds the fixture’s files')
            assert.strictEqual(diff.files.filter(file => file.status === 'renamed').length, 1, 'the fixture’s rename is one renamed file')
            assert.strictEqual(diff.files.filter(file => file.binary).length, 1, 'the fixture’s binary is one binary file')
            const twoHunks = diff.files.find(file => file.hunks.length >= 2)
            assert.isDefined(twoHunks, 'one file has two hunks for n and N to walk')

            yield* seeText(page, '[data-review-stats]', `${diff.stats.files} files`)
            yield* seeText(page, '[data-review-stats]', `+${diff.stats.additions}`)
            yield* seeText(page, '[data-review-stats]', `${diff.stats.binary} binary`)
            yield* seeText(page, '[data-review-stats]', `base ${diff.base.slice(0, 12)}`)

            for (const file of diff.files) {
              yield* seeAttached(page, `[data-file="${file.path}"]`)
              const letter = yield* attribute(page, `[data-file="${file.path}"] [data-file-status]`, 'data-file-status')
              const expected = file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : file.status === 'renamed' ? 'R' : 'M'
              assert.strictEqual(letter, expected, `${file.path} draws its status letter`)
              assert.strictEqual(
                yield* attribute(page, `[data-file="${file.path}"]`, 'data-binary'),
                String(file.binary),
                `${file.path} says whether it is binary`,
              )
            }
            yield* seeText(page, '[data-review-tree]', 'src/')
            yield* seeText(page, '[data-review-tree]', 'renamed.txt')
            yield* shoot('01-tree')

            // Selecting a file moves the diff under the tree, and Escape-free keys walk its hunks.
            const hunkFile = twoHunks ?? diff.files[0]
            assert.isDefined(hunkFile, 'the change set has a file to select')
            if (hunkFile === undefined) return yield* Effect.die(new Error('no changed file'))
            yield* clickSelector(page, `[data-file="${hunkFile.path}"]`)
            yield* seeAttached(page, `[data-review-diff="${hunkFile.path}"][data-layout="unified"]`)
            yield* seeAttached(page, '[data-hunk="0"][data-active="true"]')
            // The hunks take the focus, so `n` is the panel's key even though the page owns the rest.
            yield* Effect.promise(() => page.locator('[data-review-hunks]').focus())
            yield* pressKey(page, 'n')
            yield* seeAttached(page, '[data-hunk="1"][data-active="true"]')
            yield* pressKey(page, 'Shift+N')
            yield* seeAttached(page, '[data-hunk="0"][data-active="true"]')

            // Split is the wide screen's reading: the same hunks in two columns, and no toggle on a phone.
            if (phone(viewport)) assert.isFalse(yield* visible(page, '[data-review-layout="split"]'), 'a phone draws one column')
            if (!phone(viewport)) {
              yield* clickSelector(page, '[data-review-layout="split"]')
              yield* seeAttached(page, `[data-review-diff="${hunkFile.path}"][data-layout="split"]`)
              assert.isAbove(yield* Effect.promise(() => page.locator('[data-aside]').count()), 0, 'a split row names the other revision')
              yield* clickSelector(page, '[data-review-layout="unified"]')
              yield* seeAttached(page, `[data-review-diff="${hunkFile.path}"][data-layout="unified"]`)
            }

            // A clicked line opens its one-line input; posting it writes through `reviews.threadComment`.
            yield* clickSelector(page, '[data-review-hunks] [data-kind="add"]')
            yield* seeAttached(page, '[data-review-editor]')
            yield* fill(page, '#review-line-comment', 'Name the version.')
            yield* clickSelector(page, '#review-line-comment-add')
            yield* seeText(page, '[data-comment]', 'Name the version.')
            yield* seeAttached(page, '[data-comment][data-delivered="false"]')
            yield* seeText(page, '[data-comment]', 'pending')
            yield* shoot('02-comment')

            // The comment the input posted is on the change set the operation returns, anchored on the line it names.
            const after = yield* readThreadDiff(page, thread)
            const posted = after.comments.filter(comment => comment.body === 'Name the version.')
            assert.strictEqual(posted.length, 1, 'one submission is one comment on reviews.threadDiff')
            assert.strictEqual(posted[0]?.file, hunkFile.path)
            assert.strictEqual(posted[0]?.side, 'new')
            assert.isNumber(posted[0]?.line)
            assert.isFalse(posted[0]?.delivered ?? true, 'a fresh comment waits for the next message to the thread')

            if (phone(viewport)) {
              yield* seeTouchTarget(page, '[data-file]')
              yield* seeTouchTarget(page, '[data-review-hunks] [data-line]')
              // One column: the tree stacks above the diff, and nothing scrolls the page sideways at 390 px.
              const tree = yield* Effect.promise(() => page.locator('[data-review-tree]').boundingBox())
              const shownDiff = yield* Effect.promise(() => page.locator('[data-review-diff]').boundingBox())
              assert.isNotNull(tree)
              assert.isNotNull(shownDiff)
              assert.isBelow((tree?.y ?? 0) + (tree?.height ?? 0), (shownDiff?.y ?? 0) + 1, 'the file tree stacks above the diff')
              const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
              assert.isAtMost(overflow, 0, `the panel never scrolls the page sideways (overflows by ${overflow} px)`)
            }

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: the island mounts, reads and writes its own state')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, creates a JJ repository and a thread workspace, then drives
      // two viewports: measured ~45 s.
      180_000,
    )
  })
})
