import { Host } from '@maocode/host'
import { chromium, type Locator, type Page } from '@playwright/test'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Scratch, ScratchFailure, type ScratchState } from './instance.ts'
import { PageMeta, type PageConnection } from './page-meta.ts'
import { writeScreenshotReported } from '../../../apps/web/test/screenshot-write.ts'

/** What a recorded `mao` call printed; the transcript keeps it verbatim after `$ mao …`. */
export interface Recording {
  readonly args: ReadonlyArray<string>
  readonly exitCode: number
  readonly output: string
}

/** Scratch paths and ports differ per run; the recorded transcript names them by role so two runs diff cleanly. */
export const scrub = (state: Pick<ScratchState, 'dir' | 'url' | 'wsUrl'>, text: string) =>
  text
    .replaceAll(state.dir, '<scratch>')
    .replaceAll(state.url, '<web-url>')
    .replaceAll(state.wsUrl, '<ws-url>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gu, '<id>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/gu, '<time>')
    .replace(/boot \d+ ms/gu, 'boot <n> ms')

/**
 * Runs the real `mao` (`apps/cli/src/main.ts`) on the scratch home, from the empty scratch project, in the sealed
 * environment, and appends `$ mao …`, its output and its exit code to `<evidence>/cli.txt`.
 */
export const mao = Effect.fn('scratch mao')(function* (options: { readonly state: ScratchState; readonly args: ReadonlyArray<string> }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const layout = yield* Scratch.layout
  const env = yield* Scratch.sealedEnvironment(options.state)
  const recording = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, [layout.cli, ...options.args], { cwd: options.state.project, env, extendEnv: false, stdin: 'ignore' }),
      )
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )
      return { args: options.args, exitCode: Number(exitCode), output: [stdout.trimEnd(), stderr.trimEnd()].filter(part => part !== '').join('\n') }
    }),
  ).pipe(
    Effect.mapError(
      error => new ScratchFailure({ message: `mao ${options.args.join(' ')} could not run: ${error.message}`, hint: 'Run `pnpm install`; then retry.' }),
    ),
  )
  const quoted = options.args.map(arg => (/^[\w./:@=-]+$/u.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)).join(' ')
  const entry = `$ mao ${quoted}\n${scrub(options.state, recording.output)}\n[exit ${recording.exitCode}]\n\n`
  yield* fs
    .writeFileString(path.join(options.state.evidence, 'cli.txt'), entry, { flag: 'a' })
    .pipe(
      Effect.mapError(
        error => new ScratchFailure({ message: `could not record to ${options.state.evidence}: ${error.message}`, hint: 'Check the --evidence directory.' }),
      ),
    )
  return recording
})

export const viewports = {
  desktop: { width: 1280, height: 800, touch: false },
  phone: { width: 390, height: 844, touch: true },
} as const
export type ViewportName = keyof typeof viewports

/**
 * The shell's connection dot, which the app renders only once its transport authenticated the page. Its `status` data
 * attribute is the stable part (the class is an atomic stylesheet hash); a page that serves itself instead lands on its
 * login screen, with no dot at all.
 */
export const connectedSelector = '#connection[data-status="connected"]'

/**
 * The shell once its controls are settled: `plugins.list` answered, so the menu holds every row it will hold. The
 * launchers a plugin adds (`Board`, `Notifications`, `Pair WebMCP`) are drawn above the theme switch and `Settings`, so
 * the rows still arrive for a moment after the page connects and moving the ones below them — a press aimed at
 * `Settings` in the phone's menu while it fills lands on the row that took its place.
 */
export const settledSelector = '[data-plugins="loaded"]'

/**
 * What the page shows while it is not the connected app, read in the same pass as the failed wait.
 */
const pageState = async (page: Page) => {
  const status = await page
    .locator('#connection')
    .getAttribute('data-status', { timeout: 1_000 })
    .catch(() => undefined)
  if (status !== undefined) return `the page showed its connection ${status}`
  const mounted = await page.evaluate(() => (document.querySelector('#app')?.childElementCount ?? 0) > 0).catch(() => true)
  if (!mounted) return 'the page never rendered the app: #app is empty, so its entry module did not run'
  return `the page showed ${
    (
      await page
        .getByRole('heading')
        .first()
        .innerText()
        .catch(() => '')
    ).slice(0, 120) || 'no connection dot'
  }`
}

/**
 * What the dev server refused while the page loaded. A page carries Vite's injected client module in `<head>`, ahead of
 * the entry, so a `504 Outdated Optimize Dep` on a pre-bundled dependency stops the entry from ever importing: an empty
 * `#app`, no page error, and a capture that used to sit out its whole timeout with nothing to read.
 */
const servedInvalided = (refused: ReadonlyArray<string> | undefined) =>
  refused === undefined || refused.length === 0
    ? ''
    : `; the dev server answered ${[...new Set(refused)].slice(0, 4).join(', ')}, so its dependency pre-bundle was invalidated`

/**
 * Waits for the app's connection dot on a page that loaded, then for its controls to settle, and names both sides when
 * either never appears: what was waited for, what the page showed instead, and where to look (the page Chromium kept, or
 * the server's own log).
 */
export const waitConnected = (options: {
  readonly page: Page
  readonly file: string
  readonly log: string | undefined
  /** Test seam: how long a disconnected page keeps a capture waiting. */
  readonly timeoutMs?: number | undefined
  /** What the dev server answered meanwhile; a `504 Outdated Optimize Dep` is why no page boots. */
  readonly refused?: ReadonlyArray<string> | undefined
}) =>
  Effect.mapError(
    Effect.tryPromise({
      try: async () => {
        const timeout = options.timeoutMs ?? 60_000
        try {
          // The dot mounts on the update after the transport connected; a minute covers a cold Vite transform of the shell.
          await options.page.locator(connectedSelector).waitFor({ state: 'attached', timeout })
          // Its controls only settle once `plugins.list` answered: a step pressed before that aims at rows that move.
          await options.page.locator(settledSelector).waitFor({ state: 'attached', timeout })
        } catch {
          throw new Error(
            `waited ${timeout} ms for ${connectedSelector}, then ${settledSelector}; ${await pageState(options.page)}${servedInvalided(options.refused)}`,
          )
        }
      },
      catch: error => error,
    }),
    error =>
      new ScratchFailure({
        message: `${options.page.url()} never showed the settled, connected app: ${error instanceof Error ? error.message : String(error)}`,
        hint:
          options.log === undefined
            ? `Look at ${options.file}: the page serves itself and did not reach its server, sits on its login screen, or never finished reading its plugins.`
            : `Look at ${options.file}; read ${options.log} for server errors.`,
      }),
  )

/**
 * One interaction before a capture, in the order the flags gave it: visible text (`--click`), a CSS selector
 * (`--select`), or an ARIA role and exact accessible name (`--role tab:Usage`). Selector and role steps refuse anything
 * but exactly one visible match, searched in the topmost open dialog first.
 */
export type ShotStep =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'select'; readonly selector: string }
  | { readonly kind: 'role'; readonly role: string; readonly name: string }

/** The last open dialog in DOM order, the one drawn on top; nothing when none is open. */
const topmostDialog = async (page: Page): Promise<Locator | undefined> => {
  let top: Locator | undefined
  for (const dialog of await page.getByRole('dialog').all()) if (await dialog.isVisible()) top = dialog
  return top
}

/** The one visible match, or an error saying how many matched (the caller names the step). */
const onlyVisible = async (locator: Locator): Promise<Locator> => {
  // A drawer slides in and a dialog mounts on the update after the click that opens it: wait for one match to show,
  // then count. Counting at once would refuse a step whose target was still sliding in (a phone's Menu drawer).
  await locator
    .first()
    .waitFor({ state: 'visible', timeout: 5_000 })
    .catch(() => undefined)
  const matches: Array<Locator> = []
  for (const element of await locator.all()) if (await element.isVisible()) matches.push(element)
  const [match] = matches
  if (matches.length !== 1 || match === undefined) throw new Error(`matched ${matches.length} visible element(s); expected exactly 1`)
  return match
}

/** An ARIA role Playwright accepts; the flag is a string, and an unknown role fails at the call naming the step. */
type Role = Parameters<Page['getByRole']>[0]
// SAFETY: the flag is user input and Playwright is the check: getByRole rejects an unknown role, and the step's catch
// reports it naming the --role value.
const roleOf = (role: string): Role => role as Role

/** Runs the ordered steps on one viewport's page; a dialog opened by an earlier step scopes the later ones. */
const runSteps = async (page: Page, steps: ReadonlyArray<ShotStep>): Promise<void> => {
  for (const step of steps) {
    const dialog = await topmostDialog(page)
    const where = dialog === undefined ? '' : ' in the open dialog'
    const label =
      step.kind === 'text'
        ? `--click '${step.text}'`
        : step.kind === 'select'
          ? `--select '${step.selector}'${where}`
          : `--role '${step.role}:${step.name}'${where}`
    try {
      switch (step.kind) {
        case 'text':
          await page.getByText(step.text, { exact: true }).first().click()
          break
        case 'select':
          await (await onlyVisible(dialog === undefined ? page.locator(step.selector) : dialog.locator(step.selector))).click()
          break
        case 'role':
          await (
            await onlyVisible(
              dialog === undefined
                ? page.getByRole(roleOf(step.role), { name: step.name, exact: true })
                : dialog.getByRole(roleOf(step.role), { name: step.name, exact: true }),
            )
          ).click()
          break
      }
    } catch (error) {
      throw new Error(`${label}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
    }
  }
}

/**
 * One capture's page and where its files go: the local scratch instance's URL and evidence until the remote mode, then
 * the remote page (or the local web app served against a remote transport) with its own evidence directory.
 */
export interface ShootSource {
  readonly url: string
  readonly evidence: string
  /** The server log a failure points at; a remote capture has none on this machine. */
  readonly log: string | undefined
  /** Meta tags to add to a served page that declares no connection of its own. */
  readonly connection?: PageConnection | undefined
}

/**
 * Opens the app in Playwright's Chromium at each viewport, waits for the live connection (and `expect` text when
 * given), and saves a full-page screenshot as `<evidence>/<name>-<viewport>.png`. One browser for all viewports, closed
 * with the scope.
 */
export const shoot = Effect.fn('scratch shot')(function* (
  options: ShootSource & {
    readonly name: string
    readonly at: string
    readonly expect: string | undefined
    /** Ordered interactions run on every viewport before the shot (and before `expect` is awaited). */
    readonly steps: ReadonlyArray<ShotStep>
    readonly viewports: ReadonlyArray<ViewportName>
    /** Text to tap first on a phone viewport: there the thread list is the `Threads` switcher item, not a sidebar. */
    readonly phoneTap: string | undefined
  },
) {
  const path = yield* Path.Path
  const browser = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => chromium.launch(),
      catch: error =>
        new ScratchFailure({
          message: `Chromium did not start: ${error instanceof Error ? error.message : String(error)}`,
          hint: 'Run `pnpm exec playwright install chromium`, then retry.',
        }),
    }),
    opened => Effect.promise(() => opened.close()),
  )
  const files: Array<string> = []
  for (const name of options.viewports) {
    const viewport = viewports[name]
    const file = path.join(options.evidence, `${options.name}-${name}.png`)
    /** The page this capture kept when it gave up, and the log beside it: every failure below points at both. */
    const failed = file.replace(/\.png$/u, '-failed.png')
    const failureHint =
      options.log === undefined
        ? `Look at ${failed}; the remote server’s log is not on this machine.`
        : `Look at ${failed}; read ${options.log} for server errors.`
    const bytes = yield* Effect.tryPromise({
      try: async () => {
        const page = await browser.newPage({
          viewport: { width: viewport.width, height: viewport.height },
          reducedMotion: 'reduce',
          hasTouch: viewport.touch,
          isMobile: viewport.touch,
        })
        const refused: Array<string> = []
        page.on('response', response => {
          if (response.status() >= 500) refused.push(`http ${response.status()} to ${new URL(response.url()).pathname.slice(-50)}`)
        })
        try {
          const connection = options.connection
          if (connection !== undefined)
            await page.route('**/*', async route => {
              if (!route.request().isNavigationRequest()) return route.continue()
              const response = await route.fetch()
              const body = await response.text()
              const type = response.headers()['content-type'] ?? ''
              return route.fulfill({ response, body: type.includes('text/html') ? PageMeta.injectConnectionMeta(body, connection) : body })
            })
          await page.goto(`${options.url}${options.at}`)
          const unconnected = await Effect.runPromise(Effect.result(waitConnected({ page, file, log: options.log, refused })))
          if (unconnected._tag === 'Failure') throw unconnected.failure
          if (options.phoneTap !== undefined && viewport.touch) await page.getByText(options.phoneTap, { exact: true }).first().click()
          await runSteps(page, options.steps)
          if (options.expect !== undefined) {
            const expected = options.expect
            const timeout = 30_000
            try {
              await page.getByText(expected).first().waitFor({ state: 'visible', timeout })
            } catch {
              // Playwright's own timeout names its API, not what was asked of this page: name the viewport, the route
              // and the quoted text instead, and say what the page showed, so a connected page with the wrong view is
              // not read as a server connection failure.
              throw new ScratchFailure({
                message: `${name} screenshot of ${options.at} never showed '${expected}': waited ${timeout} ms; ${await pageState(page)}`,
                hint: failureHint,
              })
            }
          }
          return await page.screenshot({ fullPage: true, animations: 'disabled', style: '#foldkit-devtools { display: none }' })
        } catch (error) {
          // What the page showed when the wait gave up: the first thing to look at.
          await page.screenshot({ path: failed, fullPage: true }).catch(() => undefined)
          throw error
        } finally {
          await page.close()
        }
      },
      catch: error =>
        error instanceof ScratchFailure
          ? error
          : new ScratchFailure({
              message: `${name} screenshot of ${options.at} failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
              hint: failureHint,
            }),
    })
    yield* writeScreenshotReported({ file, bytes })
    files.push(file)
  }
  return files
}, Effect.scoped)
