import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@maocode/kernel-test/child'
import type { Page } from '@playwright/test'
import { ChildProcess } from 'effect/process'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, openSession, platform, pressKey, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The Landing queue panel on the real dev app, at 1280 and 390 px: the queue was a set of generated commands with no
 * surface, so this proves the panel a person opens from the palette, over a real installation and a real jj project.
 *
 * The entry is made the way a person makes one, through the app's own door: a thread, its workspace branched from the
 * project, one change snapshotted, then `integrations.enqueue`. The queue rebases it, finds no declared checks (nothing
 * to gate it on) and lands it, so the row a browser reads is the record of a landing that really happened — the parked
 * and bisected states are `plugins/integration-queue/test/ui.effect.test.ts`'s scenes and `batch.system.test.ts`'s batch.
 *
 * ⌘K opens the panel: a plugin-contributed kind is opened through the generic panel opener, and its island code is
 * fetched only then (nothing of it is in the page's entry chunk).
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** jj needs an identity in a scratch repository, for the test's own commands and for the runtime's workspace commands. */
const jjIdentity = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/** The app's own door, as the page's connection calls it: the fixtures are written through operations, never input. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

type DoorCall = (operation: string, input: Schema.Json) => ReturnType<typeof invokeOperation>

const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)

const Created = Schema.Struct({ id: Schema.String })
const Workspace = Schema.Struct({ path: Schema.String })
const Enqueued = Schema.Struct({ id: Schema.String, target: Schema.String })

/** `jj` in the scratch repository: the base the thread's workspace branches from. */
const initRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-queue-' })
  // A thread workspace defaults to the sibling `<root>-threads`, which the scoped temporary directory does not cover.
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  const jj = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const child = yield* ChildProcess.make('jj', ['--no-pager', '--color', 'never', ...args], { cwd: root, env: jjIdentity, extendEnv: true })
      const code = yield* child.exitCode
      if (Number(code) !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} exited ${Number(code)}`))
    }).pipe(Effect.scoped)
  yield* jj(['git', 'init'])
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(['describe', '-m', 'base'])
  yield* jj(['bookmark', 'create', 'main', '-r', '@'])
  yield* jj(['new'])
  return root
})

/** A thread with a workspace on `project`, one change snapshotted: what `integrations.enqueue` lands. */
const queuedEntry = (call: DoorCall, project: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const thread = (yield* decode(Created, yield* call('threads.create', { title: 'Queue proof' }))).id
    const workspace = yield* decode(Workspace, yield* call('workspaces.create', { thread, project }))
    yield* fs.writeFileString(path.join(workspace.path, 'proof.txt'), 'proof\n')
    yield* call('workspaces.snapshot', { thread, message: 'adds proof.txt' })
    return yield* decode(Enqueued, yield* call('integrations.enqueue', { thread }))
  })

/** The palette, open and holding one row: a cold dev server answers the shortcut only once its shell is up. */
const paletteWith = (page: Page, row: { readonly query: string; readonly value: string }) =>
  Effect.gen(function* () {
    const selector = `#palette-list [data-value="${row.value}"]`
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // ⌘K closes a sheet that is already open, so it is only pressed when the input is gone.
      if (!(yield* attachedWithin(page, '#palette-input', 20_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', row.query)
      if (yield* attachedWithin(page, selector, 20_000)) return selector
    }
    yield* seeVisible(page, selector, 60_000)
    return selector
  })

/** Waits for an element to be drawn, bounded: a step that never arrives names its selector. */
const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openQueue = (page: Page) =>
  Effect.gen(function* () {
    const selector = yield* paletteWith(page, { query: 'Open Landing queue', value: 'action:panel.open:integration-queue' })
    yield* Effect.promise(() => page.locator(selector).first().click())
    yield* seeVisible(page, '#queue-panel', 60_000)
  })

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

describe('Landing queue panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a real enqueue lists under its target and lands, and the queue panel opens from the palette at desktop and phone width',
      () =>
        Effect.gen(function* () {
          const repo = yield* initRepo
          const { paths, open, pageErrors } = yield* openSession('[]', {
            devArgs: ['--project', repo],
            // The queue is off by default: landing thread workspaces through it is a workflow choice.
            env: { MAOCODE_WEB_ENABLE: 'integration-queue', ...jjIdentity },
          })

          const entry = yield* Effect.gen(function* () {
            const first = yield* open(viewports[0]!)
            const call = yield* door(first)
            const enqueued = yield* queuedEntry(call, repo)
            yield* Effect.promise(() => first.close())
            return enqueued
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openQueue(page)
            // The row is grouped under the target it lands on, and its state is the queue's own.
            const row = `[data-queue-target="${entry.target}"] [data-queue-entry="${entry.id}"]`
            yield* seeVisible(page, row, 60_000)
            yield* seeVisible(page, `[data-queue-target="${entry.target}"]`, 60_000)
            // The landing is a real run on a real repository: the row moves to `landed` without a reload, through the watch.
            yield* seeVisible(page, `${row}[data-queue-state="landed"]`, 120_000)
            const state = yield* Effect.promise(() => page.locator(`${row} [data-queue-status]`).innerText())
            assert.strictEqual(state, 'landed', 'the queue landed the entry the door enqueued')
            yield* paths.shoot(page, `${viewport.name}-queue-01-landed.png`)

            // A settled entry is a record: it offers no Cancel, which only a queued or running entry has.
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(`${row} [data-queue-action="cancel"]`).count()),
              0,
              'a landed entry cannot be cancelled from the panel',
            )
            if (viewport.touch === true) yield* seeTouchTarget(page, '[data-queue-refresh]')

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime), a scratch jj repository and Chromium, then lands one entry: the first
      // palette open waits for Vite to transform the island chunk, which a cold cache makes slow.
      300_000,
    )
  })
})
