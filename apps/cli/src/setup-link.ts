import { Host } from '@maocode/host'
import { Config, Effect, Option, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The web UI's setup page as a link: `<server>/?setup`, the full-page first run the served app draws (`apps/web`,
 * `setup-page.ts`). A login link's fragment stays where it is, after the query, so the one-use code never reaches a
 * server log or a `Referer`; any other query the link had is replaced.
 */
const url = (link: string): string => {
  const parsed = new URL(link)
  parsed.search = '?setup'
  return parsed.href
}

/** The command that opens `url`: `BROWSER` when set (`none` skips it), else the platform opener by absolute path. */
const browserCommand = (options: { readonly url: string; readonly platform: string; readonly browser: string | undefined }) => {
  if (options.browser !== undefined && options.browser !== '') return options.browser === 'none' ? undefined : { command: options.browser, args: [options.url] }
  if (options.platform === 'darwin') return { command: '/usr/bin/open', args: [options.url] }
  if (options.platform === 'win32') return { command: 'C:\\Windows\\System32\\cmd.exe', args: ['/c', 'start', '', options.url] }
  return { command: '/usr/bin/xdg-open', args: [options.url] }
}

/** Same rule as `docs:serve` and the web dev server: open a tab from a terminal, never from a script; `MAOCODE_OPEN=0|1` decides. */
const open = Effect.fn('setup link browser open')(function* (target: string) {
  const wanted = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_OPEN')))
  const ci = yield* Config.option(Config.String('CI'))
  const wantsTab = wanted === undefined ? (yield* (yield* Stdio.Stdio).stdoutIsTerminal) && Option.isNone(ci) : wanted !== '0' && wanted !== 'false'
  const browser = Option.getOrUndefined(yield* Config.option(Config.String('BROWSER')))
  const command = browserCommand({ url: target, platform: (yield* Host).platform, browser })
  if (!wantsTab || command === undefined) return false
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const code = yield* Effect.scoped(
    Effect.flatMap(
      spawner.spawn(ChildProcess.make(command.command, command.args, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })),
      handle => handle.exitCode,
    ),
  ).pipe(Effect.option)
  return Option.isSome(code) && code.value === 0
})

/**
 * What the terminal reads: the link (rooted and pasteable) on stdout, then the one action left as a diagnostic. `serving`
 * is the `mao serve` this command started, which stays up until Ctrl+C.
 */
const lines = (options: { readonly url: string; readonly opened: boolean; readonly serving: boolean }): ReadonlyArray<string> => [
  `setup: ${options.url}`,
  `${options.opened ? 'next: finish setup in the browser tab that opened (MAOCODE_OPEN=0 skips opening it)' : 'next: open that link in a browser to finish setup'}${options.serving ? '; Ctrl+C stops the server' : ''}`,
]

export const setupLink = { url, open, lines }
