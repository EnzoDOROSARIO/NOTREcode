// @vitest-environment happy-dom
import { assert, afterEach, describe, it, vi } from '@effect/vitest'
import { pageUrl } from './fixtures/url.ts'
import { threadsApplication } from '../src/web/main.ts'
import { body as backlogBody } from '../src/web/views/backlog-body.ts'
import { ThreadList } from '../src/web/views/thread-list.ts'
import { body as threadListBody } from '../src/web/views/thread-list-body.ts'
import { Message as BacklogMessage } from '../src/web/views/backlog.ts'

/**
 * Every view that owns a shareable choice writes it to the address bar, through `PageUrl`: this drives each view's own
 * update with the message its control sends and reads the URL back, so a view that keeps the choice to itself (model
 * only, URL unchanged) fails here instead of breaking shareable links, reload and Back/Forward in the browser.
 */

/** The page's search, as the address bar holds it after the view answered. */
const search = () => globalThis.location.search

const list = (message: typeof ThreadList.Message.Type) => threadListBody.update(ThreadList.init().model, message, undefined)

afterEach(() => {
  vi.useRealTimers()
  globalThis.history.replaceState(null, '', '/')
})

describe('a view writes the choice it owns to the URL', () => {
  it('the thread list sort and filter', () => {
    list({ _tag: 'ChoseSort', sort: 'title' })
    assert.include(search(), 'sort=title')
    list({ _tag: 'ChoseFilter', filter: 'unread' })
    assert.include(search(), 'filter=unread')
    list({ _tag: 'ChoseSort', sort: 'recent' })
    assert.isFalse(search().includes('sort='), 'the default is an absent parameter')
  })

  it('the thread list search, once the typing stops, and its removal when the query is dropped', () => {
    vi.useFakeTimers()
    list({ _tag: 'TypedQuery', value: 'release notes' })
    assert.isFalse(search().includes('q='), 'a keystroke waits for the quiet period')
    vi.advanceTimersByTime(400)
    assert.include(search(), 'q=release+notes')
    list({ _tag: 'ClearedQuery' })
    assert.isFalse(search().includes('q='))
  })

  it('the board being open, and its close', () => {
    backlogBody.update({ open: false }, BacklogMessage.Opened(), undefined)
    assert.include(search(), 'board=1')
    backlogBody.update({ open: true }, BacklogMessage.Closed(), undefined)
    assert.isFalse(search().includes('board='))
  })

  it('the Settings section a link names, restored when the page boots on that URL', () => {
    assert.strictEqual(threadsApplication.init(pageUrl('settings=usage')).model.settingsTab, 'usage')
    assert.strictEqual(threadsApplication.init(pageUrl('settings=island%3Ahealth')).model.settingsTab, 'island:health')
    assert.strictEqual(threadsApplication.init(pageUrl()).model.settingsTab, 'general', 'no parameter, the default section')
  })
})
