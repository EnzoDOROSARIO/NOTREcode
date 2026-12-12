import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { settingsSection } from '../src/ui-metadata.ts'
import { FlipSwitch, ReadSwitch, type WebMcpBrowserShape, WebMcpSettingsMessage, WebMcpSettingsNoDeps, flipSwitch, readSwitch } from '../src/ui/settings.ts'

/**
 * Settings › WebMCP, ported from the page module `ui/settings.js` to a typed Effect UI island. The behaviours the
 * module had, one assertion each:
 *
 * 1. it contributes one Settings section (`SettingsSection`), titled WebMCP;
 * 2. a browser that has not opted in is offered the switch, and it is not disabled;
 * 3. flipping it on stores this browser's opt-in (`polyfillKey` = `mcp-b`) and shows the switch on;
 * 4. flipping it back off leaves the polyfill installed for the page, so the note says to reload;
 * 5. a browser with WebMCP built in gets the note that says so, and the switch is disabled: there is nothing to flip;
 * 6. the adapter is the page's own storage and API: this test stands a real object in for it, no mocking library.
 */

/** A browser this test stands in for: one stored opt-in, and whether the page has the API without the polyfill. */
const browserOf = (options: { readonly stored?: string | null; readonly builtIn?: boolean } = {}) => {
  const state = { stored: options.stored ?? null }
  const browser: WebMcpBrowserShape = {
    stored: Effect.sync(() => state.stored),
    store: value =>
      Effect.sync(() => {
        state.stored = value
      }),
    nativeApi: Effect.succeed(options.builtIn ?? false),
  }
  return { browser, state }
}

const toggle = Locator.attr('id', 'webmcp-polyfill')
const note = Locator.attr('id', 'webmcp-polyfill-note')

describe('Settings › WebMCP on Effect UI', () => {
  it('contributes its section as an island from the plugin’s own typed module', () => {
    assert.deepStrictEqual(settingsSection, {
      _tag: 'SettingsSection',
      plugin: 'webmcp',
      id: 'webmcp.settings',
      title: 'WebMCP',
      group: 'plugins',
      keywords: 'browser agent pair mcp-b',
      source: { _tag: 'Island', module: '@notrecode/webmcp/ui/settings' },
    })
  })

  it.effect('a browser that has not opted in is offered the switch, and flipping it opts in', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WebMcpSettingsNoDeps, {})
      // `init` asks the browser once: the switch has no other source.
      s.expectHas(ReadSwitch.make())
      s.resolve(ReadSwitch, WebMcpSettingsMessage.Read({ on: false, builtIn: false }))
      s.expect(Locator.attr('data-webmcp-settings', 'off')).toExist()
      s.expect(toggle).toHaveAttribute('aria-checked', 'false')
      // Offered, not blocked: nothing disables a browser that can still opt in.
      s.expect(toggle).toHaveAttribute('disabled', false)
      s.expect(note).toBeAbsent()
      s.click(toggle)
      // The switch is this browser's own opt-in: no operation runs, so the only work is the flip itself.
      s.expectExact(FlipSwitch.make())
      s.resolve(FlipSwitch, WebMcpSettingsMessage.Flipped({ on: true }))
      s.expect(Locator.attr('data-webmcp-settings', 'on')).toExist()
      s.expect(toggle).toHaveAttribute('aria-checked', 'true')
      s.expect(note).toBeAbsent()
    }),
  )

  it.effect('switching it off says to reload, because the polyfill stays installed for the page', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WebMcpSettingsNoDeps, {})
      s.resolve(ReadSwitch, WebMcpSettingsMessage.Read({ on: true, builtIn: false }))
      s.expect(toggle).toHaveAttribute('aria-checked', 'true')
      s.click(toggle)
      s.expectExact(FlipSwitch.make())
      s.resolve(FlipSwitch, WebMcpSettingsMessage.Flipped({ on: false }))
      s.expect(Locator.attr('data-webmcp-settings', 'off')).toExist()
      s.expect(note).toHaveText('Reload the page to unload the polyfill.')
    }),
  )

  it.effect('a browser with WebMCP built in has nothing to flip, and the note says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WebMcpSettingsNoDeps, {})
      s.resolve(ReadSwitch, WebMcpSettingsMessage.Read({ on: false, builtIn: true }))
      s.expect(toggle).toHaveAttribute('disabled', '')
      s.expect(note).toHaveText('This browser has WebMCP built in.')
    }),
  )

  it.effect('two sections keep their own reload note (their own model, one global opt-in)', () =>
    Effect.gen(function* () {
      const one = yield* HtmlScene.make(WebMcpSettingsNoDeps, {})
      const two = yield* HtmlScene.make(WebMcpSettingsNoDeps, {})
      one
        .resolve(ReadSwitch, WebMcpSettingsMessage.Read({ on: true, builtIn: false }))
        .click(toggle)
        .resolve(FlipSwitch, WebMcpSettingsMessage.Flipped({ on: false }))
      two.resolve(ReadSwitch, WebMcpSettingsMessage.Read({ on: true, builtIn: false }))
      one.expect(note).toExist()
      two.expect(note).toBeAbsent()
    }),
  )

  it.effect('the adapter reads the opt-in and native support, and flips the one the person owns', () =>
    Effect.gen(function* () {
      const { browser, state } = browserOf()
      assert.deepStrictEqual(yield* readSwitch(browser), WebMcpSettingsMessage.Read({ on: false, builtIn: false }))
      assert.deepStrictEqual(yield* flipSwitch(browser), WebMcpSettingsMessage.Flipped({ on: true }))
      assert.strictEqual(state.stored, 'mcp-b')
      assert.deepStrictEqual(yield* readSwitch(browser), WebMcpSettingsMessage.Read({ on: true, builtIn: false }))
      assert.deepStrictEqual(yield* flipSwitch(browser), WebMcpSettingsMessage.Flipped({ on: false }))
      assert.isNull(state.stored)
      // A built-in API is not the polyfill's to switch: flipping answers the state instead of writing storage.
      const builtIn = browserOf({ builtIn: true })
      assert.deepStrictEqual(yield* readSwitch(builtIn.browser), WebMcpSettingsMessage.Read({ on: false, builtIn: true }))
      assert.deepStrictEqual(yield* flipSwitch(builtIn.browser), WebMcpSettingsMessage.Read({ on: false, builtIn: true }))
      assert.isNull(builtIn.state.stored)
    }),
  )
})
