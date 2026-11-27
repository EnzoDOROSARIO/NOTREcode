import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium } from '@playwright/test'
import { Effect } from 'effect'
import { it, expect } from 'vitest'
import { connectedSelector, waitConnected } from '../src/scratch/drive.ts'

/**
 * A capture waits on the shell's connection dot before it reads anything else. That dot is a `span` with the `status`
 * data attribute; a selector for anything else never meets it, and the 60 s wait then reports only Playwright's
 * `locator.waitFor: Timeout`, with no word on what the page showed. Both cases run against real Chromium, so the selector
 * and the failure text are the ones a capture gets.
 */

it('accepts the connection dot the shell renders, and only once it reports connected', async () => {
  expect(connectedSelector).toBe('#connection[data-status="connected"]')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setContent(
      '<span id="connection" data-status="connecting"></span><span id="connection" data-status="connected" title="Connection connected">connected</span>',
    )
    await Effect.runPromise(waitConnected({ page, file: '/evidence/remote-desktop.png', log: undefined }).pipe(Effect.provide(NodeServices.layer)))
    // The dot it waited for is the connected one: a bare `#connection` would have matched the connecting dot first.
    expect(await page.locator(connectedSelector).getAttribute('title')).toBe('Connection connected')
    await page.close()
  } finally {
    await browser.close()
  }
})

it('says the entry module never ran, and names the 504 that stops a dev server from serving it', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setContent('<div id="app"></div>')
    const failed = await Effect.runPromise(
      Effect.result(
        waitConnected({
          page,
          file: '/evidence/remote-desktop.png',
          log: undefined,
          timeoutMs: 100,
          refused: ['http 504 to /node_modules/.vite/deps/effect.js', 'http 504 to /node_modules/.vite/deps/effect.js'],
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    )
    await page.close()
    expect(failed._tag).toBe('Failure')
    if (failed._tag !== 'Failure') return
    expect(failed.failure.message).toContain('#app is empty')
    // The refusals are named once each: a dependency and its importer both fail, and that is one cause.
    expect(failed.failure.message).toContain('http 504 to /node_modules/.vite/deps/effect.js,')
    expect(failed.failure.message).toContain('dependency pre-bundle was invalidated')
  } finally {
    await browser.close()
  }
})

it('fails naming what it waited for and what the page showed instead, since a served page can boot into a login', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setContent('<section id="login"><h1>Sign in</h1></section><span id="connection" data-status="connecting"></span>')
    const failed = await Effect.runPromise(
      Effect.result(waitConnected({ page, file: '/evidence/remote-desktop.png', log: '/tmp/server.log', timeoutMs: 100 })).pipe(
        Effect.provide(NodeServices.layer),
      ),
    )
    await page.close()
    expect(failed._tag).toBe('Failure')
    if (failed._tag !== 'Failure') return
    expect(failed.failure.message).toContain('the page showed its connection connecting')
    expect(failed.failure.hint).toContain('/evidence/remote-desktop.png')
    expect(failed.failure.hint).toContain('/tmp/server.log')
  } finally {
    await browser.close()
  }
})
