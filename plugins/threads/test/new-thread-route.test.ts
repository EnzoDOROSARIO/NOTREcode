// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { composerSeat } from '@notrecode/web-plugin/composer-route'
import { newThreadRouteKey } from '../src/ui/new-thread-route.ts'

/**
 * What this browser's new threads start on is published to the plugins that read it (`composerSeat.newThread`, a backlog
 * item's Start agent) as the threads plugin's page module loads — a reload that shows no new-thread page still tells them,
 * as the shell's boot read did before the pick moved here (4c-seams).
 */

const pick = { agent: 'codex', model: 'codex/gpt-6-sol', effort: 'high', account: 'codex-work', accountName: 'Codex Work' }

let pageStarts = 0

/**
 * A page start: the module runs again, against what this browser keeps. Only that one, under a query of its own: resetting
 * every module (`vi.resetModules`) gave the files after this one in its worker a second `ComposerEditor`, while the page
 * they share kept the first one registered.
 */
const loaded = async () => {
  pageStarts += 1
  const page = `../src/ui/new-thread-route.ts?page-start=${pageStarts}`
  await import(/* @vite-ignore */ page)

  return composerSeat
}

describe('the model this browser keeps for its new threads', () => {
  it('reaches a plugin that reads it as the page loads, before any new-thread page opens', async () => {
    globalThis.localStorage.setItem(newThreadRouteKey, JSON.stringify(pick))
    // The seat is the worker's: another file may have published on it.
    composerSeat.newThread.publish(null)
    assert.deepStrictEqual((await loaded()).newThread.current(), pick, 'a reload that shows no new-thread page still publishes it')
    globalThis.localStorage.removeItem(newThreadRouteKey)
  })

  it('is null for a plugin reading it once nothing is kept, or the stored one no longer decodes', async () => {
    globalThis.localStorage.removeItem(newThreadRouteKey)
    assert.isNull((await loaded()).newThread.current())
    globalThis.localStorage.setItem(newThreadRouteKey, JSON.stringify({ model: 42 }))
    assert.isNull((await loaded()).newThread.current(), 'a stored value of another shape reads as none')
    globalThis.localStorage.removeItem(newThreadRouteKey)
  })
})
