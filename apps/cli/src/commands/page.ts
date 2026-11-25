import type { KernelShape } from '@maocode/kernel'
import { pageCallOp, pageToolsOp } from '@maocode/webmcp/contracts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Option, type Schema, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCoreRuntime } from '../runtime.ts'
import { readInput } from '../stdin.ts'

/**
 * `mao page`: drives an open maocode web page through the tools it registered on `document.modelContext` (WebMCP), the
 * way an agent next to the browser does, instead of CSS selectors. It attaches to a Chrome started with
 * `--remote-debugging-port` over the DevTools protocol, or (`--launch <url>`) starts Playwright's Chromium with WebMCP
 * on that URL and closes it after the call. Both verbs run the operations an agent tool and an MCP client call.
 */

export interface PageCommandOptions {
  /** Chrome DevTools endpoint (`http://127.0.0.1:9222`), or a `ws://` page URL; default `webmcp.devtools`. */
  readonly devtools: Option.Option<string>
  /** A URL to open in Playwright's Chromium with WebMCP; closed after the call. */
  readonly launch: Option.Option<string>
  /** Which open page to drive when several are attached: a URL, title or target id substring. */
  readonly page: Option.Option<string>
}

const channelOf = (options: PageCommandOptions) => ({
  ...Option.match(options.devtools, { onNone: () => ({}), onSome: devtools => ({ devtools }) }),
  ...Option.match(options.page, { onNone: () => ({}), onSome: page => ({ page }) }),
})

/**
 * Playwright's Chromium is not a dependency of the CLI product: `--launch` is the dev/test path, the same browser the
 * web tests use. Without it, attach to a Chrome a person started.
 */
const playwrightHint =
  'Install it (`pnpm add -D @playwright/test && pnpm exec playwright install chromium`), or start Chrome with --remote-debugging-port=9222 and pass --devtools http://127.0.0.1:9222.'

/** The `http://127.0.0.1:<port>` of a browser-level `ws://…/devtools/browser/<id>` URL. */
const browserBase = (webSocketDebuggerUrl: string): string => {
  try {
    const url = new URL(webSocketDebuggerUrl)
    return `${url.protocol === 'wss:' ? 'https' : 'http'}://${url.host}`
  } catch {
    return webSocketDebuggerUrl
  }
}

const launchArgs = (options: { readonly url: string; readonly profile: string }) => [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${options.profile}`,
  '--enable-blink-features=WebMCP',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  options.url,
]

const devtoolsLine = /DevTools listening on (ws:\/\/\S+)/u

/**
 * Starts Playwright's Chromium with WebMCP on `url` and waits for the DevTools line it prints on stderr (a signal, not a
 * poll). The browser and its profile live in the caller's scope, so closing it closes the browser.
 */
const launchWebmcp = (url: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const playwright = yield* Effect.tryPromise({
      try: () => import('@playwright/test'),
      catch: error =>
        cliErrors.failure(
          `--launch needs Playwright, which this installation does not have (${error instanceof Error ? error.message : String(error)})`,
          `It is not installed next to this mao. ${playwrightHint}`,
        ),
    })
    const executable = yield* Effect.try({
      try: () => playwright.chromium.executablePath(),
      catch: () =>
        cliErrors.failure('Playwright is installed but its Chromium is not', `Run \`pnpm exec playwright install chromium\`, then retry. ${playwrightHint}`),
    })
    const profile = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-webmcp-' })
    const child = yield* spawner.spawn(ChildProcess.make(executable, launchArgs({ url, profile }), { killSignal: 'SIGKILL' }))
    const found = yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.map(line => devtoolsLine.exec(line)?.[1]),
      Stream.filter((url): url is string => url !== undefined && url !== ''),
      Stream.runHead,
      Effect.timeout('20 seconds'),
      Effect.catchTag('TimeoutError', () =>
        Effect.fail(
          cliErrors.failure(
            `Chromium did not open a DevTools port in 20 s for ${url}`,
            'Check that the URL is reachable from this machine, or start Chrome yourself with --remote-debugging-port=9222 and pass --devtools.',
          ),
        ),
      ),
    )
    if (Option.isNone(found))
      return yield* cliErrors.failure(
        `Chromium exited before opening a DevTools port for ${url}`,
        'The URL may be unreachable. Retry, or start Chrome with --remote-debugging-port=9222 and pass --devtools.',
      )
    return browserBase(found.value)
  }).pipe(Effect.withSpan('page launch', { attributes: { url } }))

/** Runs `use` with the endpoint to attach to: `--launch` starts a browser (closed after), otherwise the flag or the setting. */
const withBrowser = <A, E, R>(options: PageCommandOptions, use: (devtools: string | undefined) => Effect.Effect<A, E, R>) =>
  Option.match(options.launch, {
    onNone: () => use(Option.getOrUndefined(options.devtools)),
    onSome: url =>
      Effect.scoped(
        Effect.gen(function* () {
          const endpoint = yield* launchWebmcp(url)
          return yield* use(endpoint)
        }),
      ),
  })

/** The page channel is the webmcp built-in: say so, instead of `UnknownOperation`, when a config turned it off. */
const requireWebmcp = (kernel: KernelShape) =>
  Effect.gen(function* () {
    if (Option.isNone(yield* Effect.option(kernel.operation(pageToolsOp.id))))
      return yield* cliErrors.failure(
        'the page channel is not available: the webmcp built-in is off',
        'Enable it (`mao plugins enable webmcp`, or plugins.builtin.webmcp.enabled true in config.json), then retry.',
      )
  })

/** `--input`: one JSON object, or `-` for stdin. Omitted means `{}`, the input of `page.state` and most layout actions. */
const inputOf = (input: Option.Option<string>) =>
  Option.match(input, {
    onNone: () => Effect.succeed<Readonly<Record<string, Schema.Json>>>({}),
    onSome: raw =>
      Effect.flatMap(readInput(raw), text =>
        Effect.gen(function* () {
          const payload = text.trim() === '' ? '{}' : text
          const parsed = yield* formats
            .parseJsonPayload(payload)
            .pipe(
              Effect.mapError(error =>
                cliErrors.failure(`--input is not JSON: ${error.message}`, 'Pass one JSON object, or - to read it from stdin.', 'invalid_value'),
              ),
            )
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
            return yield* cliErrors.failure(
              '--input must be a JSON object',
              'Page tools take an object: `--input \'{"kind":"usage"}\'`; `{}` is the input of page.state and most layout actions.',
              'invalid_value',
            )
          return parsed as Readonly<Record<string, Schema.Json>>
        }),
      ),
  })

/** `mao page tools`: the tools the open page registered, as text or JSON. */
export const tools = (options: PageCommandOptions) =>
  withBrowser(options, devtools =>
    withCoreRuntime(({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        yield* requireWebmcp(kernel)
        const result = yield* kernel
          .invoke(pageToolsOp, { ...channelOf(options), ...(devtools === undefined ? {} : { devtools }) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            const place = result.page.url.length === 0 ? '(unknown page)' : result.page.url
            yield* out.line(`${place}${result.page.title.length === 0 ? '' : ` — ${result.page.title}`} · ${result.devtools}`)
            for (const tool of result.tools) yield* out.line(`${tool.name}\t${tool.readOnly ? 'read' : 'write'}\t${tool.description ?? ''}`)
            if (result.tools.length === 0) yield* out.line('the page registered no tools; check `mao webmcp page <origin>` and that webmcp is on there.')
          }),
        )
      }),
    ),
  )

/** `mao page call <tool> [--input json]`: one tool of the open page, exactly as an agent calls it. */
export const call = (tool: string, options: PageCommandOptions & { readonly input: Option.Option<string> }) =>
  withBrowser(options, devtools =>
    withCoreRuntime(({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        yield* requireWebmcp(kernel)
        const input = yield* inputOf(options.input)
        const result = yield* kernel
          .invoke(pageCallOp, { ...channelOf(options), tool, input, ...(devtools === undefined ? {} : { devtools }) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(result, out.line(result.text.length === 0 ? '{}' : result.text))
      }),
    ),
  )
