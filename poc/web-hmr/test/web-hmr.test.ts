import { spawn } from 'node:child_process'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, it } from '@effect/vitest'
import { chromium, type Page } from '@playwright/test'
import { Effect, Schema } from 'effect'

const root = join(import.meta.dirname, '..')
const pluginDirectory = join(root, '.runtime', 'plugins')
const pluginFile = join(pluginDirectory, 'titles.plugin.ts')
const headingFile = join(root, 'src', 'web', 'heading.ts')
const artifacts = join(root, 'artifacts')

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, kernelUrl: Schema.String }))
const Stats = Schema.Struct({ connectionsOpened: Schema.Number })

/** The real dev entry in a child process, so Vite and the kernel run exactly as `pnpm run dev` runs them. */
const startDev = Effect.acquireRelease(
  Effect.callback<{ readonly ready: typeof Ready.Type; readonly stop: () => void }, Error>(resume => {
    const child = spawn(process.execPath, [join(root, 'src', 'dev.ts'), '--plugins', pluginDirectory, '--port', '0'], { cwd: root })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
      const line = output.split('\n').find(candidate => candidate.startsWith('READY '))
      if (line === undefined) return
      const ready = Schema.decodeUnknownSync(Ready)(line.slice('READY '.length))
      resume(Effect.succeed({ ready, stop: () => child.kill() }))
    })
    child.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk))
    child.on('exit', code => resume(Effect.fail(new Error(`dev server exited with ${code}: ${output}`))))
  }),
  dev => Effect.sync(dev.stop),
)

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
  Effect.promise(async () => {
    const source = await readFile(options.file, 'utf8')
    assert.include(source, options.from)
    const started = performance.now()
    await writeFile(options.file, source.replace(options.from, options.to))
    await options.page.waitForFunction(
      ({ selector, expected }) => document.querySelector(selector)?.textContent?.includes(expected) === true,
      { selector: options.selector, expected: options.expected },
      { polling: 'raf', timeout: 10_000 },
    )
    return performance.now() - started
  })

const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).innerText())
const screenshot = (page: Page, name: string) => Effect.promise(() => page.screenshot({ path: join(artifacts, name), fullPage: true }))
const median = (values: ReadonlyArray<number>) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN

describe('Foldkit web plugin with hot reload of UI and server plugins', () => {
  it.live(
    'a UI edit keeps the Model; a server plugin edit restarts the live subscription on the same socket without a page reload',
    () =>
      Effect.gen(function* () {
        yield* Effect.promise(async () => {
          await rm(pluginDirectory, { recursive: true, force: true })
          await mkdir(pluginDirectory, { recursive: true })
          await mkdir(artifacts, { recursive: true })
          await copyFile(join(root, 'plugins', 'titles.plugin.ts'), pluginFile)
        })
        const originalHeading = yield* Effect.acquireRelease(
          Effect.promise(() => readFile(headingFile, 'utf8')),
          source => Effect.promise(() => writeFile(headingFile, source)),
        )
        assert.include(originalHeading, "['Threads']")

        const dev = yield* startDev
        const page = yield* openPage
        const kernelSockets: Array<string> = []
        page.on('websocket', socket => {
          if (socket.url().startsWith(dev.ready.kernelUrl.replace(/^http/, 'ws'))) kernelSockets.push(socket.url())
        })
        const stats = Effect.promise(() => fetch(`${dev.ready.kernelUrl}/stats`).then(response => response.json())).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Stats)),
        )

        yield* Effect.promise(() => page.goto(dev.ready.url))
        yield* Effect.promise(() => page.locator('#connection', { hasText: 'connection c1 · generation 2' }).waitFor())
        yield* Effect.promise(async () => {
          await page.fill('#draft', 'alpha')
          await page.getByRole('button', { name: 'New thread' }).click()
          await page.locator('#threads li', { hasText: '# alpha' }).waitFor()
        })
        yield* screenshot(page, '01-initial.png')

        // Server plugin edits: a new kernel generation, the subscription restarts, the page and socket stay.
        yield* Effect.promise(() => page.evaluate(() => (document.documentElement.dataset.marker = 'before-server-edits')))
        const serverMillis: Array<number> = []
        for (const [index, label] of ['v2', 'v3', 'v4'].entries()) {
          const from = index === 0 ? "const prefix = '#'" : `const prefix = '[${['v2', 'v3', 'v4'][index - 1]}]'`
          serverMillis.push(
            yield* editUntilVisible({ page, file: pluginFile, from, to: `const prefix = '[${label}]'`, selector: '#threads', expected: `[${label}] alpha` }),
          )
        }
        yield* screenshot(page, '02-after-server-plugin-edit.png')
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
        yield* screenshot(page, '03-after-ui-edit.png')
        assert.isUndefined(yield* Effect.promise(() => page.evaluate(() => document.documentElement.dataset.marker)), 'a UI edit is a full page reload')
        assert.include(yield* text(page, '#threads'), '[v4] alpha', 'threads come back from the server after the reload')
        const reconnects = (yield* stats).connectionsOpened - 1

        console.log(
          JSON.stringify({
            serverEditToVisibleMillis: serverMillis.map(Math.round),
            serverMedian: Math.round(median(serverMillis)),
            uiEditToVisibleMillis: uiMillis.map(Math.round),
            uiMedian: Math.round(median(uiMillis)),
            kernelReconnectsCausedByUiEdits: reconnects,
          }),
        )
        assert.isBelow(median(serverMillis), 1_000)
        assert.isBelow(median(uiMillis), 3_000)
      }).pipe(Effect.scoped),
    60_000,
  )
})
