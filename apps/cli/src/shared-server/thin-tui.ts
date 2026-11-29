import * as NodeTerminal from '@effect/platform-node/NodeTerminal'
import { Host, titleProcess } from '@maocode/host'
import { connect } from '@maocode/sdk/client'
import { mouseEnabled, parseArguments, processInput, runTui } from '@maocode/tui'
import { Config, Deferred, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import { cliErrors, type CliFailure } from '../errors.ts'
import { Output } from '../output.ts'
import { projectPath } from '../project.ts'
import type { CliRequirements } from '../runtime.ts'
import { buildKey } from './build-id.ts'
import { sharedServer, sharedServerSlots } from './attach.ts'
import { serverSession } from './server-plugin.ts'
import { readSharedServerSetting } from './setting.ts'

/**
 * `mao tui` as a thin client (plans/03-harness.md "Shared kernel for terminal sessions", §2.11, chunk D3): connect to the
 * shared server for this project's runtime, hold a session for the terminal's environment, and drive the full-screen UI
 * over that connection. No `@maocode/runtime` and no `../runtime.ts` import: a thin client never boots a kernel. `false`
 * means a shared server is out of the question (`off`, no daemon under `attach`, `--url` pointing at a plain
 * `mao serve`), and the caller runs the in-process TUI exactly as before.
 */

export interface ThinTuiOptions {
  /** `--url`: an explicit server, which is never gated on the build (a mismatch warns and the TUI still opens). */
  readonly url: string | undefined
  readonly tokenEnv: string | undefined
  readonly color: string | undefined
  readonly mouse: boolean | undefined
}

// Esc, Ctrl+C and Ctrl+D are keys the TUI handles, so the terminal's input never ends on them.
const terminalLayer = Layer.effect(
  Terminal.Terminal,
  NodeTerminal.make(() => false),
)

/** The environment the TUI's argument parser reads: the token variable `--token-env` names, plus the colour hints. */
const environment = (tokenEnv: string) =>
  Effect.gen(function* () {
    const names = [tokenEnv, 'NO_COLOR', 'COLORTERM', 'TERM']
    const values = yield* Effect.forEach(names, name => Effect.map(Config.option(Config.String(name)), value => [name, Option.getOrUndefined(value)] as const))
    return Object.fromEntries(values)
  }).pipe(Effect.orElseSucceed((): Readonly<Record<string, string | undefined>> => ({})))

const MouseFile = Schema.fromJsonString(Schema.Struct({ tui: Schema.optionalKey(Schema.Struct({ mouse: Schema.optionalKey(Schema.Boolean) })) }))

/**
 * `tui.mouse` from the installation's config.json, read here rather than through `runtimePaths`/`loadInstallation`: those
 * live in `@maocode/runtime`, which a thin client must not pull in (the import-graph test pins this).
 */
const mouseSetting = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const home = sharedServerSlots.homeOf(yield* host.env, path)
  if (home === undefined) return undefined
  const text = yield* fs.readFileString(path.join(home, 'config.json')).pipe(Effect.option)
  if (Option.isNone(text)) return undefined
  return Option.match(Schema.decodeUnknownOption(MouseFile)(text.value), { onNone: () => undefined, onSome: file => file.tui?.mouse })
}).pipe(Effect.orElseSucceed(() => undefined))

/** An explicit `--url` server, or the slot this project may attach to: the address and token a thin client connects with. */
interface TuiTarget {
  readonly url: string
  readonly token: string
  readonly project: string
  /** The daemon's build, when it answered; `undefined` for a plain `mao serve`. */
  readonly build: string | undefined
}

/**
 * Drives the TUI over a shared server. Answers `false` when there is none, which is the caller's cue to boot the
 * in-process one; anything that means "attached but broken" fails with a hint instead of pretending it ran.
 */
export const runThinTui = (options: ThinTuiOptions): Effect.Effect<boolean, CliFailure, CliRequirements> =>
  Effect.gen(function* () {
    // Attached or in-process, the full-screen client is `mao tui` in a process list.
    titleProcess('mao tui')
    const out = yield* Output
    const host = yield* Host
    const env = yield* host.env
    const argv = [
      ...(options.url === undefined ? [] : ['--url', options.url]),
      ...(options.tokenEnv === undefined ? [] : ['--token-env', options.tokenEnv]),
      ...(options.color === undefined ? [] : ['--color', options.color]),
      ...(options.mouse === undefined ? [] : [options.mouse ? '--mouse' : '--no-mouse']),
    ]
    const settings = yield* environment(options.tokenEnv ?? 'MAOCODE_TOKEN')
    const parsed = parseArguments(argv, settings)
    if (parsed._tag !== 'Run') return false
    const color = parsed.options.color
    const mouse = mouseEnabled({ flag: parsed.options.mouse, setting: yield* mouseSetting, env: settings })

    const target = yield* options.url === undefined ? slotTarget(env) : explicitTarget({ url: options.url, token: parsed.options.token })
    if (Option.isNone(target)) return false
    const chosen = target.value
    const connection = `${chosen.url.replace(/\/$/u, '')}?project=${encodeURIComponent(chosen.project)}`
    const attached = yield* Deferred.make<void>()

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const client = yield* Effect.tryPromise({
          try: () => connect(connection, { token: chosen.token, client: { kind: 'tui', name: 'mao tui' } }),
          catch: error =>
            cliErrors.failure(
              `could not open the shared server connection: ${String(error)}`,
              `Read ${chosen.url} in \`mao server status\`, or set cli.sharedServer off to run in-process.`,
              'server_unreachable',
            ),
        })
        yield* Effect.addFinalizer(() => Effect.promise(() => client.close()).pipe(Effect.ignore))
        const project = chosen.project
        yield* client.effect
          .stream(serverSession, {
            cwd: project,
            project,
            env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
            client: { pid: host.pid, build: yield* buildKey.pipe(Effect.mapError(cliErrors.renderError)) },
          })
          .pipe(
            Stream.tap(event =>
              event._tag === 'Attached'
                ? Effect.asVoid(Deferred.succeed(attached, undefined))
                : out.status('the shared server is draining; this terminal keeps its session until it ends'),
            ),
            Stream.runDrain,
            Effect.forkScoped,
          )
        const joined = yield* Deferred.await(attached).pipe(Effect.timeoutOption('10 seconds'))
        if (Option.isNone(joined)) {
          yield* out.status('warning: the shared server did not attach this terminal; running in-process.')
          yield* out.status(`hint: read the slot log, or set cli.sharedServer off.`)
          return false
        }
        // This installation's own daemon is still local to the person at the terminal; only an explicit --url is remote.
        const place = options.url === undefined ? 'local' : 'remote'
        yield* runTui({ connection: client.effect, place, color, mouse, input: processInput }).pipe(Effect.provide(terminalLayer))
        return true
      }),
    )
  })

/** The slot this project may attach to: `auto` starts one, `attach` only joins, `off` means the in-process TUI. */
const slotTarget = (env: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    // An unreadable config means `auto`, exactly as `readSharedServerSetting` documents: the runtime reports it at boot.
    const mode = yield* readSharedServerSetting({ env }).pipe(Effect.orElseSucceed(() => 'auto' as const))
    if (mode === 'off') return Option.none<TuiTarget>()
    const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
    const attached = yield* sharedServer({ project, mode, env })
    if (Option.isNone(attached)) return Option.none<TuiTarget>()
    return Option.some({ url: attached.value.server.url, token: attached.value.token, project, build: attached.value.server.build })
  })

/**
 * An explicit `--url`: never gated on the build. A shared server answers `server.info` at its own address; a plain
 * `mao serve` does not, and the caller then runs today's in-process/`--url` path. A different build warns and continues
 * (a person who pasted a URL meant that server).
 */
const explicitTarget = (options: { readonly url: string; readonly token: string | undefined }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
    const resolved = yield* fs.realPath(project).pipe(Effect.option)
    if (Option.isNone(resolved)) return Option.none<TuiTarget>()
    if (options.token === undefined) return Option.none<TuiTarget>()
    const info = yield* sharedServerSlots.daemonInfo({ url: options.url, token: options.token })
    if (Option.isNone(info)) return Option.none<TuiTarget>()
    const mine = yield* buildKey.pipe(Effect.mapError(cliErrors.renderError))
    if (info.value.build !== mine) {
      const output = yield* Output
      yield* output.status(`warning: ${options.url} runs ${info.value.build}, this terminal ${mine}; connecting anyway (an explicit --url is never gated).`)
    }
    return Option.some({ url: options.url, token: options.token, project: resolved.value, build: info.value.build })
  })
