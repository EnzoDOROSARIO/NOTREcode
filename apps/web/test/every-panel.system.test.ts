import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { ChildProcess } from 'effect/process'
import { maoCli, openSession, platform, seeAttached, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * Every panel kind the page registers opens, draws something and closes (owner round 9: "Agent messages" opened blank).
 * The session turns on every plugin that is off by default, so each view the launcher can list is here; a kind that
 * shows one thread opens on a thread with one message. Each body must leave its "Loading…" line, draw text or a frame
 * with text (a heading, a list, an empty state or an error with its recovery hint: never blank), raise no page or
 * console error, and leave the layout when closed. `MAOCODE_SCREENSHOTS=1` writes
 * `apps/web/artifacts/panels/<kind>-<viewport>.png` for review.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Plugins = Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String }))

const Kind = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  params: Schema.Array(Schema.String),
  instanceKey: Schema.NullOr(Schema.String),
})
const State = Schema.Struct({
  kinds: Schema.Array(Kind),
  layout: Schema.Struct({
    groups: Schema.Array(Schema.Struct({ panels: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })),
  }),
})
const Created = Schema.Struct({ id: Schema.String })

const stateOf = (answer: { readonly structuredContent: unknown }) => Schema.decodeUnknownSync(State)(answer.structuredContent)
const panelsOf = (state: typeof State.Type) => state.layout.groups.flatMap(group => group.panels)

/** The plugins a fresh installation leaves off: the session turns every one of them on, so no view is missing. */
const pluginsOffByDefault = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-panels-list-' })
  const listed = Schema.decodeUnknownSync(Schema.fromJsonString(Plugins))(yield* maoCli(home, ['plugins', 'list', '--json']))
  return listed.flatMap(plugin => (plugin.status === 'disabled' ? [plugin.id] : []))
})

/** jj needs an identity in a scratch repository, for the test's own commands and for the runtime's workspace commands. */
const jjIdentity = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/**
 * The project the session opens, as an owner's always has one: without it the views of a project (checkpoints, approval
 * mode, the review) answer that their operations are missing, which is the fixture, not the view.
 */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-panels-project-' })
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

/**
 * A body that drew its view: past the layout's "Loading…" line and a view's own "Loading…" or "Reading…" lines, with
 * text a person can read. A refusal a person cannot act on (an operation the page may not call, a view that could not
 * load) is a broken view, not a drawn one.
 */
const drawn = (page: Page, panel: string) =>
  Effect.promise(() =>
    page
      .waitForFunction(
        id => {
          const body = document.querySelector(`[data-wb-body="${id}"]`)
          if (!(body instanceof HTMLElement)) return false
          if (body.querySelector('iframe') !== null) return 'frame'
          const text = body.innerText.trim()
          if (/is not exposed by this server|could not load|is not granted to this view/u.test(text)) return `refused: ${text.slice(0, 200)}`
          if (text === '' || /^\s*(Loading|Reading)\b[^\n]*…\s*$/mu.test(text) || body.querySelector('[aria-busy="true"]') !== null) return false
          return 'text'
        },
        panel,
        { timeout: 30_000 },
      )
      .then(
        handle => handle.jsonValue().then(String),
        () => 'blank',
      ),
  )

/** A sandboxed frame's own document cannot be read from the page: its body is reached through Playwright's frame. */
const frameDrawn = (page: Page, panel: string) =>
  Effect.promise(() =>
    page
      .frameLocator(`[data-wb-body="${panel}"] iframe`)
      .locator('body')
      .filter({ hasText: /\S/u })
      .waitFor({ timeout: 30_000 })
      .then(
        () => true,
        () => false,
      ),
  )

const textOf = (page: Page, panel: string) =>
  Effect.promise(() =>
    page
      .locator(`[data-wb-body="${panel}"]`)
      .innerText({ timeout: 2_000 })
      .catch(() => ''),
  )

describe('web: every panel kind', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'every registered panel kind opens, draws its view without errors and closes, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const off = yield* pluginsOffByDefault
          const project = yield* makeProject
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), {
            browserArgs: webmcpBrowser,
            devArgs: ['--project', project],
            // `federation` is installation config rather than a built-in: the Team view needs it.
            env: { MAOCODE_WEB_ENABLE: [...off, 'federation'].join(','), ...jjIdentity },
          })
          if (globalThis.process?.env.MAOCODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/panels`, { recursive: true })
          const failures: Array<string> = []
          const seen = new Set<string>()
          let threadId = ''
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const { call, request } = yield* pairedTools(page, viewport)
            if (threadId === '') {
              const invoke = (operation: string, input: Schema.Json) =>
                request(operation, input).pipe(
                  Effect.tap(reply => (reply.ok ? Effect.void : Effect.die(new Error(`${operation} refused: ${JSON.stringify(reply.body)}`)))),
                )
              threadId = Schema.decodeUnknownSync(Created)((yield* invoke('threads.create', { title: 'Every panel', project })).body).id
              yield* invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'One message, so thread views have a thread.' }] })
              // A thread workspace, so the views of one thread's changes (the review, workspaces) have one to read.
              yield* invoke('workspaces.create', { thread: threadId, project })
            }
            const kinds = stateOf(yield* call('page.state')).kinds
            for (const kind of kinds) {
              seen.add(kind.id)
              const label = `${kind.id} (${viewport.name})`
              const errorsBefore = pageErrors.length
              const before = new Set(panelsOf(stateOf(yield* call('page.state'))).map(panel => panel.id))
              const params = kind.instanceKey === 'threadId' || kind.params.includes('threadId') ? { threadId } : {}
              const opened = yield* call('page.layout.open', { kind: kind.id, params })
              if (opened.isError) {
                failures.push(`${label}: page.layout.open refused: ${opened.content[0]?.text ?? ''}`)
                continue
              }
              const panels = panelsOf(stateOf(opened)).filter(panel => panel.kind === kind.id)
              const panel = panels.find(candidate => !before.has(candidate.id)) ?? panels.at(-1)
              if (panel === undefined) {
                failures.push(`${label}: no panel in the layout after page.layout.open`)
                continue
              }
              yield* call('page.layout.activate', { panel: panel.id })
              yield* seeAttached(page, `[data-wb-body="${panel.id}"]`)
              const how = yield* drawn(page, panel.id)
              if (how === 'blank') failures.push(`${label}: blank or still loading: ${JSON.stringify((yield* textOf(page, panel.id)).slice(0, 120))}`)
              if (how.startsWith('refused: ')) failures.push(`${label}: ${how}`)
              if (how === 'frame' && !(yield* frameDrawn(page, panel.id))) failures.push(`${label}: its frame drew nothing`)
              yield* paths.shoot(page, `panels/${kind.id}-${viewport.name}.png`)
              const errors = pageErrors.slice(errorsBefore)
              if (errors.length > 0) failures.push(`${label}: page errors: ${errors.join(' | ').slice(0, 400)}`)
              const closed = yield* call('page.layout.close', { panel: panel.id })
              if (closed.isError || panelsOf(stateOf(closed)).some(candidate => candidate.id === panel.id))
                failures.push(`${label}: still in the layout after page.layout.close`)
            }
            yield* Effect.promise(() => page.close())
          }
          assert.isAbove(seen.size, 30, 'the page registers the shell and plugin kinds')
          assert.deepStrictEqual(failures, [], 'every panel kind opens, draws and closes')
        }).pipe(Effect.scoped),
      // Justified: one dev process with every plugin on, then ~60 kinds opened twice, each awaiting its drawn body.
      600_000,
    )
  })
})
