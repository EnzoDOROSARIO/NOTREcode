import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { Console, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, wsUrl: Schema.String, home: Schema.String }))

export const platform = NodeServices.layer

const screenshots = globalThis.process?.env.MAOCODE_SCREENSHOTS === '1'

export const layout = Effect.map(Path.Path, path => {
  const root = path.resolve(import.meta.dirname, '..')
  const artifacts = path.join(root, 'artifacts')
  return {
    root,
    dev: path.join(root, 'src', 'dev.ts'),
    artifacts,
    // The artifacts are committed reference screenshots: a test run must not rewrite them. Refresh them on purpose with
    // `MAOCODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/web.system.test.ts`.
    shoot: (page: Page, name: string) =>
      screenshots ? Effect.promise(() => page.screenshot({ path: path.join(artifacts, name), fullPage: true })) : Effect.void,
  }
})
type Layout = Effect.Success<typeof layout>

/** The real dev entry in a child process, so Vite and the runtime run exactly as `pnpm run dev` runs them. */
const startDev = (options: { readonly paths: Layout; readonly home: string; readonly scriptFile: string }) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(process.execPath, [options.paths.dev, '--port', '0', '--home', options.home], {
      cwd: options.paths.root,
      env: { MAOCODE_SCRIPTED_MODEL: options.scriptFile },
      extendEnv: true,
    })
    yield* child.stderr.pipe(Stream.decodeText, Stream.runForEach(Console.error), Effect.forkScoped)
    const line = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('READY ')),
      Stream.runHead,
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`the dev server exited with ${yield* child.exitCode} before READY`))
    return yield* Schema.decodeUnknownEffect(Ready)(line.value.slice('READY '.length))
  })

const openBrowser = Effect.acquireRelease(
  Effect.promise(() => chromium.launch()),
  browser => Effect.promise(() => browser.close()),
).pipe(Effect.flatMap(browser => Effect.promise(() => browser.newPage({ viewport: { width: 390, height: 640 } }))))

/**
 * One dev session: a fresh installation home, a scripted model script, the dev process and Chromium booting
 * concurrently, then the page. Page errors are collected for the test's final assertion; closing the scope kills the
 * dev process and the browser.
 */
export const openSession = (script: string) =>
  Effect.gen(function* () {
    const paths = yield* layout
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-' })
    const home = path.join(scratch, 'home')
    const scriptFile = path.join(scratch, 'turns.json')
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(scriptFile, script)
    if (screenshots) yield* fs.makeDirectory(paths.artifacts, { recursive: true })

    const [ready, page] = yield* Effect.all([startDev({ paths, home, scriptFile }), openBrowser], { concurrency: 'unbounded' })
    const pageErrors: Array<string> = []
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') pageErrors.push(message.text())
    })
    yield* Effect.promise(async () => {
      await page.goto(ready.url)
      await page.locator('#connection', { hasText: 'connected' }).waitFor({ timeout: 0 })
    })
    return { paths, page, pageErrors }
  })

/** Waits on a DOM signal (no timeout of its own); the test's deadline bounds a hung run. */
export const seeText = (page: Page, selector: string, text: string) => Effect.promise(() => page.locator(selector, { hasText: text }).waitFor({ timeout: 0 }))

export const fill = (page: Page, selector: string, value: string) => Effect.promise(() => page.fill(selector, value))

export const click = (page: Page, role: 'button', name: string) => Effect.promise(() => page.getByRole(role, { name }).click())

export const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).innerText())
