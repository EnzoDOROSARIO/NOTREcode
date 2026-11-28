/* oxlint-disable antislop/require-safety-comment-for-type-assertion -- poc/ is evidence, not product code: this spike is throwaway measurement code, and the rules it breaks police product boundaries (typed external payloads, injected services, no argv passthrough) that a proof of concept deliberately does not have yet. */
import { chromium } from '@playwright/test'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { Effect, Exit, Option } from 'effect'
import { processTable, treeRssMb } from '../src/processes.ts'
import { optional, round, type EngineResult } from './result.ts'
import type { EngineInput } from './playwright-engine.ts'

const settle = Effect.sleep('1500 millis')

/**
 * Lightpanda is not a Playwright browser: it speaks CDP, so Playwright attaches as a CDP client and every surface the
 * protocol does not implement shows up in `unsupported` rather than in a made-up number.
 */
const waitForCdp = (endpoint: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const response = yield* client.execute(HttpClientRequest.get(endpoint)).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (response !== undefined && response.status === 200) {
        const body = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
        const parsed = yield* Effect.sync(() => {
          try {
            return JSON.parse(body) as { webSocketDebuggerUrl?: string }
          } catch {
            return undefined
          }
        })
        if (parsed?.webSocketDebuggerUrl !== undefined) return parsed.webSocketDebuggerUrl
      }
      yield* Effect.sleep('250 millis')
    }
    return yield* Effect.die(new Error('lightpanda printed no webSocketDebuggerUrl'))
  }).pipe(Effect.provide(FetchHttpClient.layer))

export const measureLightpanda = (input: EngineInput) =>
  Effect.gen(function* () {
    const unsupported: Array<string> = []
    const started = performance.now()
    const run = yield* Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const port = 7411
        const handle = yield* spawner.spawn(
          ChildProcess.make('/home/emi/tools/lightpanda-x86_64-linux', ['serve', '--host', '127.0.0.1', '--port', String(port)], {
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            forceKillAfter: '2 seconds',
          }),
        )
        const wsUrl = yield* waitForCdp(`http://127.0.0.1:${port}/json/version`)
        const browser = yield* Effect.tryPromise(() => chromium.connectOverCDP(wsUrl))
        const launchMs = round(performance.now() - started)
        const pid = handle.pid
        yield* settle
        const idle = yield* processTable
        const idleRssMb = treeRssMb(idle, pid)
        const context = yield* Effect.tryPromise(async () => browser.contexts()[0] ?? (await browser.newContext()))
        const page = yield* Effect.tryPromise(() => context.newPage())
        const messages: Array<string> = []
        page.on('console', message => messages.push(message.text()))
        let requests = 0
        page.on('request', () => {
          requests += 1
        })
        yield* optional(
          unsupported,
          'login',
          Effect.tryPromise(() => page.goto(input.loginUrl, { waitUntil: 'load', timeout: 30_000 })),
        )
        yield* optional(
          unsupported,
          'goto',
          Effect.tryPromise(() => page.goto(input.url, { waitUntil: 'load', timeout: 30_000 })),
        )
        yield* settle
        const loaded = yield* processTable
        const pageRssMb = treeRssMb(loaded, pid)
        const dom = yield* optional(
          unsupported,
          'dom',
          Effect.tryPromise(() => page.content()),
        )
        const aria = yield* optional(
          unsupported,
          'aria',
          Effect.tryPromise(() => page.locator('body').ariaSnapshot()),
        )
        const screenshot = yield* optional(
          unsupported,
          'screenshot',
          Effect.tryPromise(() => page.screenshot({ type: 'png' })),
        )
        const external = yield* Effect.exit(Effect.tryPromise(() => page.goto('https://example.com/', { waitUntil: 'load', timeout: 15_000 })))
        const allowed = yield* Effect.exit(Effect.tryPromise(() => page.goto(input.url, { waitUntil: 'load', timeout: 15_000 })))
        yield* Effect.tryPromise(() => browser.close()).pipe(Effect.catch(() => Effect.void))
        yield* handle.kill({ killSignal: 'SIGTERM' })
        yield* handle.exitCode.pipe(Effect.timeout('10 seconds'), Effect.ignore)
        return {
          launchMs,
          idleRssMb,
          pageRssMb,
          domBytes: Option.isSome(dom) ? new TextEncoder().encode(dom.value).byteLength : null,
          ariaBytes: Option.isSome(aria) ? new TextEncoder().encode(aria.value).byteLength : null,
          ariaNodes: Option.isSome(aria) ? aria.value.split('\n').filter(line => /^\s*-\s/u.test(line)).length : null,
          consoleEntries: messages.length,
          networkRequests: requests,
          screenshotBytes: Option.isSome(screenshot) ? screenshot.value.byteLength : null,
          blockedExternal: Exit.isFailure(external),
          allowedDevServer: Exit.isSuccess(allowed),
          pid,
        }
      }),
    )
    const after = yield* processTable
    return {
      engine: 'lightpanda',
      version: 'Lightpanda 1.0.6 (lightpanda-x86_64-linux)',
      binaryBytes: 76_649_800,
      launchMs: run.launchMs,
      idleRssMb: run.idleRssMb,
      pageRssMb: run.pageRssMb,
      domBytes: run.domBytes,
      ariaBytes: run.ariaBytes,
      ariaNodes: run.ariaNodes,
      consoleEntries: run.consoleEntries,
      networkRequests: run.networkRequests,
      screenshotBytes: run.screenshotBytes,
      actMs: null,
      actTarget: null,
      blockedExternal: run.blockedExternal,
      allowedDevServer: run.allowedDevServer,
      guard: 'none offered: the CDP server has no origin or egress filter',
      leftoverPids: treeRssMb(after, run.pid) === 0 && !after.some(sample => sample.pid === run.pid) ? 0 : 1,
      unsupported,
      note: 'one shared CDP server per worker; contexts are separate but the process is not per thread',
    } satisfies EngineResult
  }).pipe(Effect.timeout('5 minutes'))
