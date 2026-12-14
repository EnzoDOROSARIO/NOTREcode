import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadHosts, LoadOptions, Remember, StartBarEvents, StartBarMessage, StartBarNoDeps } from '@notrecode/threads/web/start-bar-component'

/**
 * The new-thread start bar as data (`views/start-bar-component.ts`): it reads what the folder can start from on the
 * chosen machine, hands the page the remembered pick, and a pick is emitted and remembered for the folder. The real
 * server is in `new-thread-start.system.test.ts`.
 */

const now = 1_700_000_000_000
const hour = 3_600_000
const ref = (name: string) => ({ base: name, name, remote: null, date: now - 3 * hour, author: 'Ada', description: `${name} tip` })
const options = { project: '/srv/app', vcs: 'git' as const, bases: [ref('main'), ref('release')], workspaces: [], base: 'main', mode: 'folder' as const }
const rich = {
  ...options,
  bases: [
    ...options.bases,
    { base: 'origin/main', name: 'main', remote: 'origin', date: now - 50 * hour, author: 'Grace', description: 'merge the login fix' },
  ],
  workspaces: [{ name: 'fix', path: '/srv/app-trees/fix', date: now - 2 * 24 * hour, author: 'Ada', description: 'fix the login cookie' }],
}
const option = (value: string) => Locator.attr('data-where-option', value)

describe('the new-thread start bar', () => {
  it.effect('reads the folder’s options and the paired servers, then hands the page the remembered pick', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: ['worker-b'] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: { ...options, mode: 'workspace' }, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'workspace' }),
      )
      assert.deepStrictEqual(s.model.hosts, ['worker-b'])
    }),
  )

  it.effect('a folder no workspace can come from runs in place, whatever was remembered', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/notes',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(
        LoadOptions,
        StartBarMessage.LoadedOptions({ options: { project: '/srv/notes', vcs: null, bases: [], workspaces: [], base: '', mode: 'workspace' }, now }),
      ).emitted(StartBarEvents.Loaded({ project: '/srv/notes', host: '', vcs: null, base: '', mode: 'folder' }))
    }),
  )

  it.effect('a base picks a new workspace from it and remembers it for the folder, on the chosen machine', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: 'worker-b',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: ['worker-b'] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: 'worker-b', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.send(StartBarMessage.ToggledWhere({ open: true }))
      s.send(StartBarMessage.Picked({ value: 'base:release' }))
        .emitted(StartBarEvents.ChoseWhere({ mode: 'workspace', base: 'release' }))
        .expectExact(Remember.make({ project: '/srv/app', host: 'worker-b', mode: 'workspace', base: 'release' }))
        .resolve(Remember, StartBarMessage.Remembered({ error: '' }))
      assert.isFalse(s.model.whereOpen)
      // A machine picked from its menu closes it and gives the focus back to the chip.
      s.send(StartBarMessage.ToggledHost({ open: true }))
      assert.isTrue(s.model.hostOpen)
      s.send(StartBarMessage.Picked({ value: 'host:' })).emitted(StartBarEvents.AnsweredHost(), StartBarEvents.ChoseHost({ host: '' }))
      assert.isFalse(s.model.hostOpen)
      s.resolve(HtmlCommand.Focus, { found: true })
    }),
  )

  it.effect('groups the folder, its existing worktrees and the branches to start from, each with its last revision', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'workspace',
        base: 'release',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: rich, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-where-group')).toHaveCount(3)
      s.expect(Locator.attr('data-where-group', 'folder')).toHaveText(/In the folder.*app/u)
      s.expect(Locator.attr('data-where-group', 'workspaces')).toHaveText(/Existing worktrees/u)
      s.expect(Locator.attr('data-where-group', 'bases')).toHaveText(/New worktree from/u)
      s.expect(option('workspace:/srv/app-trees/fix')).toHaveText(/fix.*2d.*Ada · fix the login cookie/u)
      s.expect(option('base:release')).toHaveText(/release.*3h.*Ada · release tip/u)
      s.expect(option('base:release')).toHaveAttribute('aria-selected', 'true')
      s.expect(option('base:origin/main')).toBeAbsent()
    }),
  )

  it.effect('the Remote filter swaps the local branches for the remote ones', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: rich, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-where-refs', 'local')).toHaveAttribute('aria-pressed', 'true')
      s.click(Locator.attr('data-where-refs', 'remote'))
      s.expect(Locator.attr('data-where-refs', 'remote')).toHaveAttribute('aria-pressed', 'true')
      s.expect(option('base:origin/main')).toHaveText(/origin\/main.*2d.*Grace · merge the login fix/u)
      s.expect(option('base:release')).toBeAbsent()
    }),
  )

  it.effect('an existing worktree starts the thread in its folder', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: rich, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.send(StartBarMessage.ToggledWhere({ open: true }))
      s.send(StartBarMessage.Picked({ value: 'workspace:/srv/app-trees/fix' })).emitted(StartBarEvents.ChoseFolder({ project: '/srv/app-trees/fix' }))
      assert.isFalse(s.model.whereOpen)
    }),
  )

  it.effect('Runs on ends with Add a machine…, which hands the page the guided pairing instead of a CLI hint', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartBarNoDeps, { id: 'thread-start', project: '', host: '', mode: 'folder', base: '', pending: null, openHost: false })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(
        StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }),
      )
      s.click(Locator.attr('data-start-host', 'local'))
      s.expect(Locator.attr('data-host-option', 'add-machine')).toHaveText(/Add a machine…/u)
      s.expect(Locator.text('notre servers add')).toBeAbsent()
      // The kit's menu turns a press on that row into its pick, as it does for a machine's row.
      const story = yield* Story.make(StartBarNoDeps, { id: 'thread-start', project: '', host: '', mode: 'folder', base: '', pending: null, openHost: false })
      story.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      story
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      story.send(StartBarMessage.ToggledHost({ open: true }))
      story.send(StartBarMessage.Picked({ value: 'add-machine' })).emitted(StartBarEvents.AnsweredHost(), StartBarEvents.RequestedAddMachine())
      assert.isFalse(story.model.hostOpen)
    }),
  )

  // The add-flow council (r37 #7): Connect runs in the background and the chip carries it; Back reopens Runs on.
  it.effect('the chip says a computer is connecting, a refusal reopens the form, and Back draws Runs on open', () =>
    Effect.gen(function* () {
      const base = { id: 'thread-start', project: '', host: '', mode: 'folder' as const, base: '', openHost: false }
      const connecting = yield* HtmlScene.make(StartBarNoDeps, { ...base, pending: { name: 'box', failed: false } })
      connecting.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      connecting
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      connecting.expect(Locator.attr('data-start-pending', 'connecting')).toHaveText(/Connecting box…/u)
      const failed = yield* Story.make(StartBarNoDeps, { ...base, pending: { name: 'box', failed: true } })
      failed.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      failed
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      const reopened = yield* Story.make(StartBarNoDeps, { ...base, pending: null, openHost: true })
      assert.isTrue(reopened.model.hostOpen)
      reopened.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      reopened
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      reopened.send(StartBarMessage.ToggledHost({ open: false })).emitted(StartBarEvents.AnsweredHost())
      reopened.resolve(HtmlCommand.Focus, { found: true })
    }),
  )
})
