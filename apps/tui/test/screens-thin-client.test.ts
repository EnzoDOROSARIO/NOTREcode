import { assert, describe, it } from '@effect/vitest'
import { ScreenRegistry } from '../src/app/screens/index.ts'

/**
 * A thin client — `notre tui` attaching to this installation's own daemon — is a `remote` channel and a `local` place: it
 * offers what this installation has, so a plugin screen is listed even while its plugin is off, where it says which
 * command turns it on. A server the user chose with `--url` is a `remote` place, and offers only what it exposes.
 *
 * These prove the availability reads the place, not the transport: before, a thin client attached to its own daemon listed
 * none of the plugin screens and answered `/budgets` with `unknown command`.
 */

const ownDaemon = { channel: 'remote', place: 'local', selected: null, tools: [] } as const
const chosenServer = { channel: 'remote', place: 'remote', selected: null, tools: [] } as const

describe('the screens a thin client offers', () => {
  it('lists a plugin screen on this installation’s own daemon, which the transport alone would hide', () => {
    const listed = ScreenRegistry.entries(ownDaemon).map(entry => entry.slash)
    assert.include(listed, 'budgets')
    assert.include(listed, 'tasks')
  })

  it('lists every plugin screen a fresh install ships off, so no slash command is unknown', () => {
    const listed = ScreenRegistry.entries(ownDaemon).map(entry => entry.slash)
    for (const slash of ['backlog', 'queue', 'drops', 'devices', 'federation', 'compute']) assert.include(listed, slash)
  })

  it('offers only what a server chosen with --url exposes', () => {
    const listed = ScreenRegistry.entries(chosenServer).map(entry => entry.slash)
    assert.notInclude(listed, 'budgets')
    assert.notInclude(listed, 'tasks')
  })

  it('lists portals once a thread is open on its own daemon, and never on a chosen server exposing nothing', () => {
    assert.include(
      ScreenRegistry.entries({ ...ownDaemon, selected: 't1' }).map(entry => entry.slash),
      'portals',
    )
    assert.notInclude(
      ScreenRegistry.entries({ ...chosenServer, selected: 't1' }).map(entry => entry.slash),
      'portals',
    )
  })
})
