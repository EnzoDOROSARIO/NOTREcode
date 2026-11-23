import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { Console, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientResponse } from 'effect/http'
import { ChildProcess } from 'effect/process'

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, kernelUrl: Schema.String }))
const Stats = Schema.Struct({ connectionsOpened: Schema.Number })

export const platform = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)

export const layout = Effect.map(Path.Path, path => {
  const root = path.resolve(import.meta.dirname, '..')
  const runtime = path.join(root, '.runtime')
  const pluginDirectory = path.join(runtime, 'plugins')
  return {
    root,
    runtime,
    pluginDirectory,
    historyDirectory: path.join(runtime, 'history'),
    pluginFile: path.join(pluginDirectory, 'titles.plugin.ts'),
    headingFile: path.join(root, 'src', 'web', 'heading.ts'),
    threadListFile: path.join(root, 'src', 'web', 'thread-list.ts'),
    artifact: (name: string) => path.join(root, 'artifacts', name),
    dev: path.join(root, 'src', 'dev.ts'),
    pluginSource: path.join(root, 'plugins', 'titles.plugin.ts'),
  }
})
type Layout = Effect.Success<typeof layout>

/** Fresh `.runtime/` with the sample plugin; the edited UI sources are restored when the scope closes. */
const prepare = (paths: Layout) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.remove(paths.runtime, { recursive: true, force: true })
    yield* fs.makeDirectory(paths.pluginDirectory, { recursive: true })
    yield* fs.copyFile(paths.pluginSource, paths.pluginFile)
    for (const file of [paths.headingFile, paths.threadListFile])
      yield* Effect.acquireRelease(fs.readFileString(file), source => Effect.orDie(fs.writeFileString(file, source)))
  })

/** The real dev entry in a child process, so Vite and the kernel run exactly as `pnpm run dev` runs them. Closing the scope kills it. */
const startDev = (paths: Layout) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(
      process.execPath,
      [paths.dev, '--plugins', paths.pluginDirectory, '--history', paths.historyDirectory, '--port', '0'],
      { cwd: paths.root },
    )
    yield* child.stderr.pipe(Stream.decodeText, Stream.runForEach(Console.error), Effect.forkScoped)
    const line = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('READY ')),
      Stream.runHead,
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`dev server exited with ${yield* child.exitCode} before READY`))
    return yield* Schema.decodeUnknownEffect(Ready)(line.value.slice('READY '.length))
  })

const openPage = Effect.acquireRelease(
  Effect.promise(() => chromium.launch()),
  browser => Effect.promise(() => browser.close()),
).pipe(Effect.flatMap(browser => Effect.promise(() => browser.newPage({ viewport: { width: 390, height: 640 } }))))

/**
 * Dev process and Chromium boot concurrently; the page loads, shows connection c1 on generation 2 (base + hot plugins)
 * and holds one thread `alpha`. Page errors, kernel WebSockets and `GET /stats` are exposed for assertions.
 */
export const openSession = Effect.gen(function* () {
  const paths = yield* layout
  yield* prepare(paths)
  const [ready, page] = yield* Effect.all([startDev(paths), openPage], { concurrency: 'unbounded' })
  const pageErrors: Array<string> = []
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') pageErrors.push(message.text())
  })
  const kernelSockets: Array<string> = []
  page.on('websocket', socket => {
    if (socket.url().startsWith(ready.kernelUrl.replace(/^http/, 'ws'))) kernelSockets.push(socket.url())
  })
  const client = yield* HttpClient.HttpClient
  const stats = client.get(`${ready.kernelUrl}/stats`).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Stats)))
  yield* Effect.promise(async () => {
    await page.goto(ready.url)
    await page.locator('#connection', { hasText: 'connection c1 · generation 2' }).waitFor({ timeout: 0 })
    await page.fill('#draft', 'alpha')
    await page.getByRole('button', { name: 'New thread' }).click()
    await page.locator('#threads li', { hasText: '# alpha' }).waitFor({ timeout: 0 })
  })
  return { paths, page, pageErrors, kernelSockets, stats }
})

/**
 * Rewrites a file and resolves with the edit→visible milliseconds once the page shows the expected text. No timeout of
 * its own: the caller's deadline (the test timeout) bounds it, so a loaded machine only slows it down.
 */
export const editUntilVisible = (options: {
  readonly page: Page
  readonly file: string
  readonly from: string
  readonly to: string
  readonly selector: string
  readonly expected: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const source = yield* fs.readFileString(options.file)
    if (!source.includes(options.from)) return yield* Effect.die(new Error(`${options.file} no longer contains ${options.from}`))
    const started = performance.now()
    yield* fs.writeFileString(options.file, source.replace(options.from, options.to))
    yield* Effect.promise(() =>
      options.page.waitForFunction(
        ({ selector, expected }) => document.querySelector(selector)?.textContent?.includes(expected) === true,
        { selector: options.selector, expected: options.expected },
        { polling: 'raf', timeout: 0 },
      ),
    )
    return performance.now() - started
  })

export const pageMarker = (page: Page) => Effect.promise(() => page.evaluate(() => document.documentElement.dataset.marker))
export const setPageMarker = (page: Page, value: string) =>
  Effect.promise(() => page.evaluate(marker => (document.documentElement.dataset.marker = marker), value))
export const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).innerText())
export const inputValue = (page: Page, selector: string) => Effect.promise(() => page.inputValue(selector))
