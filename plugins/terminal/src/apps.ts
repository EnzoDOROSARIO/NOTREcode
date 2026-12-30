import { launch } from '@notrecode/host/launch'
import type { ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Option } from 'effect'
import type { PlatformError } from 'effect/PlatformError'
import { type TerminalAppId, TerminalAppRefused, terminalAppSetting } from './terminal-app.ts'

/**
 * Open in Ghostty (the item's name; the app itself is a setting): the desktop terminal this machine already has, started
 * on a thread's workspace folder. The table is data, as `host-open`'s editors are, in the order they are preferred.
 *
 * Only macOS, and one form for all three: `/usr/bin/open -a <the bundle found> <folder>`. Each of these apps declares the
 * folder document type (`public.directory`) in its Info.plist, so `open` hands the folder over and the app opens a window
 * in it — Ghostty's own CLI has no `+new-window` on macOS ("+new-window is not supported on this platform"), and its
 * `open -na … --args --working-directory=…` shape does not hold when an instance already runs. The bundle's path is
 * passed, never a name, so the app found is the app started. The folder is one argument of its own, never part of a shell
 * line, and no code of a block is ever passed on.
 *
 * The order (owner, 2026-12-29): Ghostty when it is installed, else the system's own Terminal, which every Mac has; iTerm2
 * only when the setting names it.
 */

/** One terminal app: where its bundle lives, and the program and arguments that open a folder in it. */
export interface TerminalAppDefinition {
  readonly id: TerminalAppId
  readonly title: string
  /** The app bundle the machine is looked for: a `~/` prefix is the person's home. */
  readonly bundle: string
  /** The program and its arguments: an absolute program, the folder as one argument of its own. */
  readonly command: (options: { readonly bundle: string; readonly folder: string }) => {
    readonly program: string
    readonly args: ReadonlyArray<string>
  }
}

export const terminalApps: ReadonlyArray<TerminalAppDefinition> = [
  {
    id: 'ghostty',
    title: 'Ghostty',
    bundle: '/Applications/Ghostty.app',
    command: ({ bundle, folder }) => ({ program: '/usr/bin/open', args: ['-a', bundle, folder] }),
  },
  {
    id: 'terminal',
    title: 'Terminal',
    bundle: '/System/Applications/Utilities/Terminal.app',
    command: ({ bundle, folder }) => ({ program: '/usr/bin/open', args: ['-a', bundle, folder] }),
  },
  {
    id: 'iterm',
    title: 'iTerm2',
    bundle: '/Applications/iTerm.app',
    command: ({ bundle, folder }) => ({ program: '/usr/bin/open', args: ['-a', bundle, folder] }),
  },
]

/** One app this machine has, with the bundle it was found at. */
export interface FoundTerminalApp {
  readonly id: TerminalAppId
  readonly title: string
  readonly bundle: string
}

const resolved = (bundle: string, home: string) => (bundle.startsWith('~/') ? `${home}${bundle.slice(1)}` : bundle)

/** The apps this machine has, in preference order: each bundle looked for once, a missing one skipped. */
export const foundApps = (options: {
  readonly fs: FileSystem.FileSystem
  readonly home: string
  readonly apps?: ReadonlyArray<TerminalAppDefinition> | undefined
}): Effect.Effect<ReadonlyArray<FoundTerminalApp>, PlatformError> =>
  Effect.forEach(options.apps ?? terminalApps, app => {
    const bundle = resolved(app.bundle, options.home)
    return Effect.map(options.fs.exists(bundle), exists => (exists ? Option.some({ id: app.id, title: app.title, bundle }) : Option.none<FoundTerminalApp>()))
  }).pipe(Effect.map(found => found.flatMap(Option.toArray)))

const noneFound = (apps: ReadonlyArray<TerminalAppDefinition>) =>
  new TerminalAppRefused({
    message: `No terminal app was found: this machine has none of ${apps.map(app => app.title).join(', ')}.`,
    hint: `Install one of them, or name the id of one you have in \`${terminalAppSetting}\` (${apps.map(app => app.id).join(', ')}).`,
  })

/**
 * Opens `folder` in the preferred terminal app: the configured one when this machine has it, else the first found. A
 * machine that is not macOS, an app list with nothing found, and a program that will not start are refusals; a program
 * still running when the wait ends counts as started (a terminal app holds its window).
 */
export const openApp = Effect.fn('terminal app open')(function* (options: {
  readonly fs: FileSystem.FileSystem
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly platform: string
  readonly home: string
  readonly folder: string
  readonly app?: TerminalAppId | undefined
  readonly apps?: ReadonlyArray<TerminalAppDefinition> | undefined
  readonly timeoutMillis: number
}): Effect.fn.Return<{ readonly app: TerminalAppId; readonly title: string; readonly folder: string }, TerminalAppRefused> {
  const apps = options.apps ?? terminalApps
  const title = (id: TerminalAppId) => apps.find(app => app.id === id)?.title ?? id
  if (options.platform !== 'darwin')
    return yield* new TerminalAppRefused({
      message: `Open in ${options.app === undefined ? 'a terminal app' : title(options.app)} works on macOS only, and this machine runs ${options.platform}.`,
      hint: 'Open the folder yourself, or run the code with Run in terminal, which needs no app.',
    })
  const info = yield* options.fs.stat(options.folder).pipe(Effect.orElseSucceed(() => undefined))
  if (info === undefined || info.type !== 'Directory')
    return yield* new TerminalAppRefused({
      message: `Cannot open ${options.folder}: it does not exist or is not a folder.`,
      hint: 'Open the thread again once its workspace is there, or check Where the thread works.',
    })

  // A folder that cannot be read is an app this machine does not have, never a defect: the refusal below names the setting.
  const found = yield* foundApps({ fs: options.fs, home: options.home, apps }).pipe(Effect.orElseSucceed(() => []))
  const configured = options.app === undefined ? undefined : found.find(app => app.id === options.app)
  const chosen = configured ?? found[0]
  if (chosen === undefined) return yield* noneFound(apps)
  const definition = apps.find(app => app.id === chosen.id)
  if (definition === undefined) return yield* noneFound(apps)
  const { program, args } = definition.command({ bundle: chosen.bundle, folder: options.folder })
  yield* launch({ spawner: options.spawner, program, args, timeoutMillis: options.timeoutMillis }).pipe(
    Effect.mapError(
      failure =>
        new TerminalAppRefused({
          message: `${chosen.title} could not open ${options.folder}: ${failure.program} ${failure.reason === 'start' ? 'could not start' : 'exited with'} ${failure.detail}.`,
          hint: `Open it yourself, or name another app in \`${terminalAppSetting}\` (${apps.map(app => app.id).join(', ')}).`,
        }),
    ),
  )

  return { app: chosen.id, title: chosen.title, folder: options.folder }
})
