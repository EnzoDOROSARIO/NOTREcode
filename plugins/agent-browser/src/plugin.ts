import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import {
  BrowserRefused,
  browserClick,
  browserOffMessage,
  browserClose,
  browserConsole,
  browserFill,
  browserNavigate,
  browserNetwork,
  browserScreenshot,
  browserSnapshot,
  browserStatus,
  operations,
} from './contracts.ts'
import { makeSidecarDriver } from './driver.ts'
import { browserPanelUi } from './ui-metadata.ts'

/**
 * A worker-local browser per thread: a Playwright sidecar process this machine starts for a thread, in a profile it
 * makes, that agents inspect (snapshot, screenshot, console, network) and drive (navigate, click, fill) through typed
 * operations, and that closes with the thread.
 *
 * Off by default, because it spends a browser process and machine time, and because no test yet proves the isolation the
 * plan owes (OS sandbox, egress and portal grants). Turned on, it never falls back to the user's signed-in browser:
 * a browser it cannot start is a refusal that names the fix.
 *
 * The installation reaches it through the `agent-browser` runtime built-in
 * (`packages/runtime/src/agent-browser-builtin.ts`), which owns the switch a person flips (`notre plugins enable
 * agent-browser`), exposes these nine operations on every channel from one declaration and closes a thread's browser
 * when that thread is archived or purged. This module keeps its own `enabled` option for an embedder that loads it
 * directly.
 */
export const BrowserOptions = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  adapter: Schema.optionalKey(Schema.Literal('playwright')),
  profileRoot: Schema.optionalKey(Schema.String),
})
export type BrowserOptions = typeof BrowserOptions.Type

const off = () =>
  Effect.fail(
    new BrowserRefused({
      message: browserOffMessage,
      hint: 'Turn it on where a browser may run: `notre plugins enable agent-browser` (an embedder passing `agent-browser.enabled` does the same). It starts its own Chromium in a fresh profile and never opens the browser you are signed into.',
    }),
  )

const loopback = (value: string) => {
  try {
    const host = new URL(value).hostname
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export const browserPlugin = (options: BrowserOptions = {}) =>
  definePlugin({
    id: 'agent-browser',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(BrowserOptions)(options)
      if (settings.enabled !== true)
        return [
          contribute(browserNavigate).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserStatus).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserSnapshot).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserClick).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserFill).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserScreenshot).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserConsole).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserNetwork).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserClose).impl({ name: 'off', strength: 'default', run: off }),
          // Its panel either way: opened while the browser is off, it names the switch instead of showing nothing.
          browserPanelUi,
        ]
      const driver = yield* makeSidecarDriver({ profileRoot: settings.profileRoot })
      yield* Effect.addFinalizer(() => driver.closeAll)

      return [
        contribute(browserNavigate).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.navigate(input), { threadId: input.threadId }),
        }),
        contribute(browserStatus).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.isOpen(input.threadId), open => ({ open })),
        }),
        contribute(browserSnapshot).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => driver.snapshot(input.threadId),
        }),
        contribute(browserClick).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.click(input), { threadId: input.threadId }),
        }),
        contribute(browserFill).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.fill(input), { threadId: input.threadId }),
        }),
        contribute(browserScreenshot).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.screenshot(input.threadId), base64 => ({ base64 })),
        }),
        contribute(browserConsole).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.console(input.threadId), entries => ({ entries })),
        }),
        contribute(browserNetwork).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.network(input.threadId), entries => ({ entries })),
        }),
        contribute(browserClose).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.close(input.threadId), { threadId: input.threadId }),
        }),
        // Leaving loopback is leaving this machine: a person decides that once, on the call that does it.
        // Its panel: the frame beside the thread, its URL, and the hand-off (`src/ui/browser-panel.ts`).
        browserPanelUi,
        contribute(browserNavigate).admit({
          name: 'egress-approval',
          guard: input =>
            Effect.succeed(
              loopback(input.url)
                ? Verdict.allow
                : Verdict.ask(`navigating thread ${input.threadId} to ${input.url} leaves this machine; a person must approve`),
            ),
        }),
      ]
    }),
  })
