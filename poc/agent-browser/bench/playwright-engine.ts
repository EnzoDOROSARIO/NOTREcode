import { Effect, Exit, Option } from 'effect'
import { openThreadBrowser } from '../src/browser.ts'
import { processTable, treeRssMb } from '../src/processes.ts'
import { optional, round, type EngineResult } from './result.ts'

export interface EngineInput {
  readonly url: string
  readonly origin: string
  /** A fresh one-use `mao web login` link: every engine signs in before it is measured, so it sees the app, not the gate. */
  readonly loginUrl: string
}

/** RSS is sampled after the page settles: a browser that has just launched is still starting its renderer. */
const settle = Effect.sleep('1500 millis')

/**
 * Playwright driving the bundled Chromium, through the prototype's own thread browser: the launch, open, snapshot,
 * screenshot, role-click and teardown measured here are the ones the plugin would use.
 */
export const measurePlaywright = (input: EngineInput) =>
  Effect.gen(function* () {
    const unsupported: Array<string> = []
    const started = performance.now()
    const run = yield* Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* openThreadBrowser('thread-a')
        const launchMs = round(performance.now() - started)
        yield* settle
        const idle = yield* processTable
        const idleRssMb = browser.pid === 0 ? null : treeRssMb(idle, browser.pid)
        yield* browser.open({ url: input.loginUrl, allowedOrigins: [input.origin] })
        yield* browser.snapshot
        yield* browser.act({ command: 'goto', url: input.url })
        yield* settle
        const loaded = yield* processTable
        const pageRssMb = browser.pid === 0 ? null : treeRssMb(loaded, browser.pid)
        const snapshot = yield* browser.snapshot
        const screenshot = yield* optional(unsupported, 'screenshot', browser.screenshot)
        const clickable = snapshot.refs.find(ref => ref.role === 'button' || ref.role === 'link')
        const act =
          clickable === undefined
            ? yield* optional(unsupported, 'act', browser.act({ command: 'press', key: 'Tab' }))
            : yield* optional(unsupported, 'act', browser.act({ command: 'click', ref: clickable.ref }))
        const allowed = yield* optional(unsupported, 'goto-own-page', browser.act({ command: 'goto', url: input.url }))
        const external = yield* Effect.exit(browser.act({ command: 'goto', url: 'https://example.com/' }))
        return {
          launchMs,
          idleRssMb,
          pageRssMb,
          domBytes: snapshot.domBytes,
          ariaBytes: new TextEncoder().encode(snapshot.tree).byteLength,
          ariaNodes: snapshot.nodes,
          consoleEntries: snapshot.console.length,
          networkRequests: snapshot.network.requests,
          blockedExternal: Exit.isFailure(external),
          allowedDevServer: Option.isSome(allowed),
          actMs: Option.isSome(act) ? act.value.milliseconds : null,
          actTarget: Option.isSome(act) ? act.value.target : null,
          screenshotBytes: Option.isSome(screenshot) ? screenshot.value.byteLength : null,
          pid: browser.pid,
        }
      }),
    )
    const after = yield* processTable
    return {
      engine: 'playwright',
      version: 'Playwright 1.65.1, Chromium 1255 (chrome-headless-shell)',
      binaryBytes: null,
      launchMs: run.launchMs,
      idleRssMb: run.idleRssMb,
      pageRssMb: run.pageRssMb,
      domBytes: run.domBytes,
      ariaBytes: run.ariaBytes,
      ariaNodes: run.ariaNodes,
      consoleEntries: run.consoleEntries,
      networkRequests: run.networkRequests,
      screenshotBytes: run.screenshotBytes,
      actMs: run.actMs,
      actTarget: run.actTarget,
      blockedExternal: run.blockedExternal,
      allowedDevServer: run.allowedDevServer,
      guard: 'context.route allowlist of origins (application level, not a sandbox)',
      leftoverPids: run.pid === 0 ? 0 : after.some(sample => sample.pid === run.pid) ? 1 : 0,
      unsupported,
      note: 'one Chromium process tree per thread; the binary is the Playwright download already in ~/.cache/ms-playwright',
    } satisfies EngineResult
  }).pipe(Effect.timeout('5 minutes'))
