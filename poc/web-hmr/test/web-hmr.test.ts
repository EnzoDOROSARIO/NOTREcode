import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { chromium, type Page } from '@playwright/test'
import { Console, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientResponse } from 'effect/http'
import { ChildProcess } from 'effect/process'

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, kernelUrl: Schema.String }))
const Stats = Schema.Struct({ connectionsOpened: Schema.Number })

const layout = Effect.map(Path.Path, path => {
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
    artifacts: path.join(root, 'artifacts'),
    artifact: (name: string) => path.join(root, 'artifacts', name),
    dev: path.join(root, 'src', 'dev.ts'),
    pluginSource: path.join(root, 'plugins', 'titles.plugin.ts'),
  }
})
type Layout = Effect.Success<typeof layout>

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

/** Rewrites a file and resolves once the page shows the expected text; the delta is the edit→visible latency. */
const editUntilVisible = (options: {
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
    assert.include(source, options.from)
    const started = performance.now()
    yield* fs.writeFileString(options.file, source.replace(options.from, options.to))
    yield* Effect.promise(() =>
      options.page.waitForFunction(
        ({ selector, expected }) => document.querySelector(selector)?.textContent?.includes(expected) === true,
        { selector: options.selector, expected: options.expected },
        { polling: 'raf', timeout: 10_000 },
      ),
    )
    return performance.now() - started
  })

const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).innerText())
const screenshot = (page: Page, path: string) => Effect.promise(() => page.screenshot({ path, fullPage: true }))
const median = (values: ReadonlyArray<number>) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN

const platform = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)

describe('Foldkit web plugin with hot reload of UI and server plugins', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a UI edit keeps the Model; a server plugin edit restarts the live subscription on the same socket without a page reload',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const paths = yield* layout
          const { pluginFile, headingFile, threadListFile } = paths
          yield* fs.remove(paths.runtime, { recursive: true, force: true })
          yield* fs.makeDirectory(paths.pluginDirectory, { recursive: true })
          yield* fs.makeDirectory(paths.artifacts, { recursive: true })
          yield* fs.copyFile(paths.pluginSource, pluginFile)
          const originalHeading = yield* Effect.acquireRelease(fs.readFileString(headingFile), source => Effect.orDie(fs.writeFileString(headingFile, source)))
          assert.include(originalHeading, "['Threads']")
          yield* Effect.acquireRelease(fs.readFileString(threadListFile), source => Effect.orDie(fs.writeFileString(threadListFile, source)))

          const ready = yield* startDev(paths)
          const page = yield* openPage
          const pageErrors: Array<string> = []
          page.on('pageerror', error => pageErrors.push(error.message))
          page.on('console', message => {
            if (message.type() === 'error') pageErrors.push(message.text())
          })
          const kernelSockets: Array<string> = []
          page.on('websocket', socket => {
            if (socket.url().startsWith(ready.kernelUrl.replace(/^http/, 'ws'))) kernelSockets.push(socket.url())
          })
          const stats = HttpClient.get(`${ready.kernelUrl}/stats`).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Stats)))

          yield* Effect.promise(() => page.goto(ready.url))
          yield* Effect.promise(() => page.locator('#connection', { hasText: 'connection c1 · generation 2' }).waitFor())
          yield* Effect.promise(async () => {
            await page.fill('#draft', 'alpha')
            await page.getByRole('button', { name: 'New thread' }).click()
            await page.locator('#threads li', { hasText: '# alpha' }).waitFor()
          })
          yield* screenshot(page, paths.artifact('01-initial.png'))

          // Server plugin edits: a new kernel generation, the subscription restarts, the page and socket stay.
          yield* Effect.promise(() => page.evaluate(() => (document.documentElement.dataset.marker = 'before-server-edits')))
          const serverMillis: Array<number> = []
          for (const [index, label] of ['v2', 'v3', 'v4'].entries()) {
            const from = index === 0 ? "const prefix = '#'" : `const prefix = '[${['v2', 'v3', 'v4'][index - 1]}]'`
            serverMillis.push(
              yield* editUntilVisible({ page, file: pluginFile, from, to: `const prefix = '[${label}]'`, selector: '#threads', expected: `[${label}] alpha` }),
            )
          }
          yield* screenshot(page, paths.artifact('02-after-server-plugin-edit.png'))
          assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => document.documentElement.dataset.marker)), 'before-server-edits', 'no page reload')
          assert.deepStrictEqual(kernelSockets.length, 1, 'the browser opened one kernel WebSocket')
          assert.strictEqual((yield* stats).connectionsOpened, 1, 'the server accepted one connection: no reconnect')
          // An editor save can fire the watcher twice past the debounce under load, so the count is a floor; the socket identity is the claim.
          const connection = yield* text(page, '#connection')
          assert.match(connection, /^connection c1 · generation \d+$/)
          assert.isAtLeast(Number(connection.split('generation ')[1]), 5)

          // UI edits: the Foldkit Vite plugin reloads the page and restores the Model, so the unsent draft survives.
          yield* Effect.promise(() => page.fill('#draft', 'unsent draft'))
          const uiMillis: Array<number> = []
          for (const [index, label] of ['Threads (1)', 'Threads (2)', 'Threads (3)'].entries()) {
            const from = index === 0 ? "['Threads']" : `['Threads (${index})']`
            uiMillis.push(yield* editUntilVisible({ page, file: headingFile, from, to: `['${label}']`, selector: '#heading', expected: label }))
            assert.strictEqual(yield* Effect.promise(() => page.inputValue('#draft')), 'unsent draft', 'the draft survived the reload')
          }
          yield* screenshot(page, paths.artifact('03-after-ui-edit.png'))
          assert.isUndefined(yield* Effect.promise(() => page.evaluate(() => document.documentElement.dataset.marker)), 'a UI edit is a full page reload')
          assert.include(yield* text(page, '#threads'), '[v4] alpha', 'threads come back from the server after the reload')

          // Bundled contribution edits: the thread-list Bundle's module reloads the same way, and its slice of the Model survives.
          const bundleMillis: Array<number> = []
          for (const [index, label] of ['Start thread 1', 'Start thread 2', 'Start thread 3'].entries()) {
            const from = index === 0 ? "const submitLabel = 'New thread'" : `const submitLabel = 'Start thread ${index}'`
            bundleMillis.push(
              yield* editUntilVisible({ page, file: threadListFile, from, to: `const submitLabel = '${label}'`, selector: '#new-thread', expected: label }),
            )
            assert.strictEqual(yield* Effect.promise(() => page.inputValue('#draft')), 'unsent draft', 'the draft survived the bundle reload')
          }
          assert.include(yield* text(page, '#threads'), '[v4] alpha', 'threads come back after the bundle reload')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          const reconnects = (yield* stats).connectionsOpened - 1

          yield* Console.log(
            JSON.stringify({
              serverEditToVisibleMillis: serverMillis.map(Math.round),
              serverMedian: Math.round(median(serverMillis)),
              uiEditToVisibleMillis: uiMillis.map(Math.round),
              uiMedian: Math.round(median(uiMillis)),
              bundleEditToVisibleMillis: bundleMillis.map(Math.round),
              bundleMedian: Math.round(median(bundleMillis)),
              kernelReconnectsCausedByUiEdits: reconnects,
            }),
          )
          assert.isBelow(median(serverMillis), 1_000)
          assert.isBelow(median(uiMillis), 3_000)
          assert.isBelow(median(bundleMillis), 3_000)
        }),
      60_000,
    )
  })
})
