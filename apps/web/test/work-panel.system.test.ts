import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { jj } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { writeScreenshotReported } from './screenshot-write.ts'
import { fill, openSession, platform, pressKey, seeAttached, seeText, type Viewport, waitStep } from './dev-session.ts'

/**
 * The Work panel and the thread's Work card on the real dev app, at 1280 and 390 px (docs/research/work-panel-2026-12-07.md),
 * over a scratch jj repository whose trunk landed two items and an ask with `Work-Done` and `Changelog:` trailers, with one
 * built commit off trunk, a decision waiting for the person and two threads working on it.
 *
 * Before the plugin is enabled the palette has no Work row (what an installation shows today: the plugin ships off);
 * after, the list groups the rows by stage, Needs you narrows to the two asks the person owes, a row opens its detail with
 * Close and Decline, the board draws a column per stage on a desktop, the changelog lists the landed lines, and the
 * thread's card shows its plan's items with their stage.
 *
 * Evidence: `plugins/workstream/artifacts/`, refreshed with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
const cli = `${import.meta.dirname}/../../cli/src/main.ts`

const mao = (options: { readonly home: string; readonly cwd: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [code, stdout, stderr] = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cli, ...options.args], {
            cwd: options.cwd,
            env: { HOME: options.home, MAOCODE_HOME: options.home, MAOCODE_PROJECT: options.cwd, MAOCODE_OPEN: '0' },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        return yield* Effect.all(
          [handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString)],
          { concurrency: 'unbounded' },
        )
      }),
    )
    if (Number(code) !== 0) return yield* Effect.die(new Error(`mao ${options.args.join(' ')} exited ${Number(code)}: ${stderr}`))
    return stdout
  })

const git = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { stdin: 'ignore' }))
      const code = Number(yield* handle.exitCode)
      if (code !== 0) return yield* Effect.die(new Error(`git ${args.join(' ')} exited ${code}`))
    }),
  )

const front = (lines: ReadonlyArray<string>) => ['---', ...lines, '---', ''].join('\n')

const asksFile = (landedRev: string) =>
  [
    front(['work: workstream', 'id: ws000003']),
    '# Asks',
    '',
    `- [ ] Reveal a file in Finder from its row ^ak000001 state:landed seen:#3 rev:${landedRev}`,
    '- [ ] Diffs: a folder tree or a flat list ^ak000002 state:decided seen:#7 answer:#9 owner:person',
    '- [ ] Thread titles are too long on a phone ^ak000003 state:answered seen:#4 answer:#5',
    '- [ ] Dark mode for diagrams ^ak000004 state:open seen:#11',
    '- [ ] Remove the sound when a run finishes ^ak000005 state:declined seen:#2 reason:"kept as a setting"',
    '',
  ].join('\n')

const ThreadCreated = Schema.Struct({ id: Schema.String })
const decodeThread = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadCreated))

/** A jj repository whose `main` is trunk: two items and an ask landed with trailers, one item built off trunk. */
const seedRepository = (project: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const work = path.join(project, 'plans', 'work')
    yield* fs.makeDirectory(work, { recursive: true })
    const run = (args: ReadonlyArray<string>) => jj({ args: [...args], cwd: project })
    yield* run(['git', 'init'])
    yield* fs.writeFileString(path.join(work, 'files.md'), `${front(['work: workstream', 'id: ws000001'])}# Files panel\n`)
    yield* fs.writeFileString(
      path.join(work, 'files-highlight.md'),
      `${front(['work: plan', 'id: pn000001', 'workstream: ws000001'])}# Highlighting\n\n- [ ] Highlighted lines stay lit while you scroll ^tm000001\n- [ ] Wrap long lines ^tm000002\n- [ ] A minimap beside the scrollbar ^tm000003\n- [ ] Sticky scroll headers ^tm000004\n`,
    )
    yield* fs.writeFileString(
      path.join(work, 'terminal.md'),
      `${front(['work: workstream', 'id: ws000002'])}# Terminal\n\n- [ ] Split panes ^tm000005\n- [ ] Copy a selection without a menu ^tm000006\n`,
    )
    yield* fs.writeFileString(path.join(work, 'asks.md'), asksFile('0000000'))
    yield* run(['commit', '-m', 'docs(plans): seed the work files'])
    yield* fs.writeFileString(path.join(project, 'highlight.txt'), 'lit\n')
    yield* run(['commit', '-m', 'feat(files): keep highlighted lines lit\n\nWork-Done: tm000001\nChangelog: Highlighted lines stay lit while you scroll'])
    yield* fs.writeFileString(path.join(project, 'terminal.txt'), 'copy\n')
    yield* run(['commit', '-m', 'feat(terminal): copy a selection without a menu\n\nWork-Item: tm000006\nChangelog: Selecting text in the terminal copies it'])
    yield* fs.writeFileString(path.join(project, 'finder.txt'), 'reveal\n')
    yield* run(['commit', '-m', "feat(files): reveal a file in Finder\n\nChangelog: Reveal a file in Finder from its row\nChangelog: Copy a file's path"])
    const landed = (yield* run(['log', '--no-graph', '-r', '@-', '-T', 'commit_id.short(12)'])).trim()
    yield* fs.writeFileString(path.join(work, 'asks.md'), asksFile(landed))
    yield* run(['commit', '-m', 'docs(work): record the landed ask\n\nChangelog: none'])
    yield* run(['bookmark', 'create', 'main', '-r', '@-'])
    // trunk() is `main@origin`: a bare remote holds the landed line, as a real repository's origin does.
    const remote = path.join(project, '..', 'origin.git')
    yield* git(['init', '--bare', '-q', remote])
    yield* run(['git', 'remote', 'add', 'origin', remote])
    yield* run(['git', 'push', '-b', 'main'])
    yield* fs.writeFileString(path.join(project, 'wrap.txt'), 'wrap\n')
    yield* run(['describe', '-m', 'feat(files): wrap long lines\n\nWork-Done: tm000002'])
    yield* run(['new', 'main'])
  })

const openWork = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', 'Open Work')
    const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:workstream.work"]')
    yield* Effect.promise(() => row.waitFor({ timeout: 15_000 }))
    yield* Effect.promise(() => row.click())
    yield* seeAttached(page, '#work-panel [data-work-list]')
  })

const shoot = (options: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly directory: string }) => (page: Page, name: string) =>
  Effect.gen(function* () {
    if (globalThis.process?.env.MAOCODE_SCREENSHOTS !== '1') return
    yield* options.fs.makeDirectory(options.directory, { recursive: true })
    const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled', style: '#foldkit-devtools { display: none }' }))
    yield* writeScreenshotReported({ file: options.path.join(options.directory, name), bytes })
  })

const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('web: the Work panel and the thread Work card', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows every item and ask by stage, the person’s asks, the board, the changelog and the thread’s card',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, pageErrors, home } = yield* openSession('[]')
          const project = path.join(home, '..', 'project')
          yield* fs.makeDirectory(project, { recursive: true })
          yield* seedRepository(project)
          const at = { home, cwd: project }
          const root = path.resolve(import.meta.dirname, '..', '..', '..')
          const workShot = shoot({ fs, path, directory: path.join(root, 'plugins', 'workstream', 'artifacts') })

          // Today: the plugin ships off, so the palette offers no Work view.
          const before = yield* open(viewports[0] ?? { name: 'desktop', width: 1280, height: 800 })
          yield* pressKey(before, `${modKey}+k`)
          yield* fill(before, '#palette-input', 'Open Work')
          yield* waitStep({ page: before, step: 'the palette answered', locator: before.locator('#palette-list') })
          assert.strictEqual(yield* Effect.promise(() => before.locator('[data-value="action:panel.open:workstream.work"]').count()), 0)
          yield* workShot(before, 'work-desktop-00-before.png')

          const sticky = (yield* decodeThread(yield* mao({ ...at, args: ['threads', 'new', 'Sticky scroll headers', '--json'] }))).id
          const highlight = (yield* decodeThread(yield* mao({ ...at, args: ['threads', 'new', 'Highlighting pass', '--json'] }))).id
          yield* mao({ ...at, args: ['plugins', 'enable', 'workstream'] })
          yield* mao({ ...at, args: ['workstream', 'link', '--thread', sticky, '--nodes', '["tm000004"]', '--root', project] })
          yield* mao({ ...at, args: ['workstream', 'link', '--thread', highlight, '--nodes', '["pn000001"]', '--root', project] })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openWork(page)
            yield* seeText(page, '[data-work-group="landed"]', 'Landed')
            yield* seeText(page, '[data-work-needs="close"]', 'Needs your close')
            yield* seeAttached(page, '[data-work-row="tm000002"][data-work-stage="built"]')
            yield* seeAttached(page, '[data-work-row="tm000004"][data-work-stage="in-progress"]')
            yield* workShot(page, `work-${viewport.name}-01-list.png`)

            yield* click(page, '[data-work-needs-filter]')
            yield* seeAttached(page, '[data-work-row="ak000002"]')
            yield* click(page, '[data-work-row="ak000001"]')
            yield* seeAttached(page, '[data-work-detail="ak000001"] [data-work-action="close-ask"]')
            yield* seeText(page, '[data-work-detail="ak000001"] [data-work-on-trunk="true"]', 'on trunk')
            yield* workShot(page, `work-${viewport.name}-02-needs-you.png`)
            yield* click(page, '[data-work-action="close-detail"]')
            yield* click(page, '[data-work-needs-filter]')

            if (viewport.width >= 768) {
              yield* click(page, '[data-work-view="board"]')
              yield* seeAttached(page, '[data-work-column="built"] [data-work-card="tm000002"]')
              yield* workShot(page, `work-${viewport.name}-03-board.png`)
            }

            yield* click(page, '[data-work-view="changelog"]')
            yield* seeText(page, '[data-work-changelog]', 'Highlighted lines stay lit while you scroll')
            yield* seeText(page, '[data-work-changelog]', "Copy a file's path")
            yield* workShot(page, `work-${viewport.name}-04-changelog.png`)
            yield* click(page, '[data-work-view="list"]')

            // Both threads are drafts (nothing sent yet), folded in the list: the palette finds a thread by its title.
            yield* pressKey(page, `${modKey}+k`)
            yield* fill(page, '#palette-input', 'Highlighting pass')
            const threadRow = page.locator('#palette-list [role="option"]', { hasText: 'Highlighting pass' }).first()
            yield* waitStep({ page, step: 'the thread in the palette', locator: threadRow })
            yield* Effect.promise(() => threadRow.click())
            yield* seeText(page, '#thread-title', 'Highlighting pass')
            if (viewport.width >= 768) {
              yield* waitStep({ page, step: 'the Work card', locator: page.locator('[data-context-card="workstream.work"]').first() })
              yield* workShot(page, `work-${viewport.name}-05-card.png`)
            } else yield* workShot(page, `work-${viewport.name}-05-thread.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      300_000,
    )
  })
})
