import { HtmlCommand } from '@effect/ui/html'
import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadHosts, LoadOptions, Remember, StartBarEvents, StartBarMessage, StartBarNoDeps } from '../src/web/views/start-bar-component.ts'

/**
 * The new-thread start bar as data (`views/start-bar-component.ts`): it reads what the folder can start from on the
 * chosen machine, hands the page the remembered pick, and a pick is emitted and remembered for the folder. The real
 * server is in `new-thread-start.system.test.ts`.
 */

const ref = (name: string) => ({ base: name, name, remote: null, date: 1_700_000_000_000, author: 'Ada', description: `${name} tip` })
const options = { project: '/srv/app', vcs: 'git' as const, bases: [ref('main'), ref('release')], workspaces: [], base: 'main', mode: 'folder' as const }

describe('the new-thread start bar', () => {
  it.effect('reads the folder’s options and the paired servers, then hands the page the remembered pick', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, { id: 'thread-start', project: '/srv/app', host: '', mode: 'folder', base: '' })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: ['worker-b'] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: { ...options, mode: 'workspace' } })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'workspace' }),
      )
      assert.deepStrictEqual(s.model.hosts, ['worker-b'])
    }),
  )

  it.effect('a folder no workspace can come from runs in place, whatever was remembered', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, { id: 'thread-start', project: '/srv/notes', host: '', mode: 'folder', base: '' })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: { project: '/srv/notes', vcs: null, bases: [], workspaces: [], base: '', mode: 'workspace' } })).emitted(
        StartBarEvents.Loaded({ project: '/srv/notes', host: '', vcs: null, base: '', mode: 'folder' }),
      )
    }),
  )

  it.effect('a base picks a new workspace from it and remembers it for the folder, on the chosen machine', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, { id: 'thread-start', project: '/srv/app', host: 'worker-b', mode: 'folder', base: '' })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: ['worker-b'] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options })).emitted(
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
      s.send(StartBarMessage.Picked({ value: 'host:' })).emitted(StartBarEvents.ChoseHost({ host: '' }))
      assert.isFalse(s.model.hostOpen)
      s.resolve(HtmlCommand.Focus, { found: true })
    }),
  )
})
