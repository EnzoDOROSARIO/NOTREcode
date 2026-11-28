import { CliFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Host, titleProcess } from '@maocode/host'
import { runtimePaths } from '@maocode/runtime'
import { makeNodeHttpServer } from '@maocode/transport'
import { SecureRandom } from 'effect/crypto'
import { PlatformError } from 'effect'
import { Clock, Duration, Effect, FileSystem, Option, Path, Ref, References, Schema, Stream, SubscriptionRef, type Scope } from 'effect'
import { HttpServer } from 'effect/http'
import { cliErrors, type CliFailure } from '../errors.ts'
import type { CliRequirements } from '../runtime.ts'
import { buildKey, builtAtOf } from './build-id.ts'
import { envKey } from './environment.ts'
import { makeProjectRuntimes } from './projects.ts'
import { makeSharedServerRouter, type SharedServerRouterOptions } from './router.ts'
import type { ServerInfo } from './server-plugin.ts'
import { homeKey, type ServerFile, type SlotPaths, slotPaths, writeAtomic } from './slot.ts'
import { makeSessionRegistry } from './sessions.ts'

/** The `server.lock` body: the daemon pid that owns the slot. Liveness is checked, never a heartbeat. */
const ServerLock = Schema.Struct({ pid: Schema.Int })
const decodeServerLock = Schema.fromJsonString(ServerLock)

/** A whole daemon that died leaves its lock; a lock names a live pid only while that daemon runs. */
const readServerLock = (paths: SlotPaths) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(paths.serverLock).pipe(
      Effect.catchIf(
        error => error.reason._tag === 'NotFound',
        () => Effect.succeed(undefined),
      ),
    )
    if (text === undefined) return Option.none<number>()
    return Option.map(Schema.decodeUnknownOption(decodeServerLock)(text), lock => lock.pid)
  })

const isMissing = (error: PlatformError.PlatformError) => error.reason._tag === 'NotFound'
const alreadyExists = (error: PlatformError.PlatformError) => error.reason._tag === 'AlreadyExists'

/**
 * Claims the slot for this process. A lock a live daemon holds means another one already serves this home, build and
 * secret set: this process exits 0 without touching anything. A lock left by a dead pid is removed and claimed.
 */
const claimServer = (paths: SlotPaths) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const host = yield* Host
    yield* fs.makeDirectory(paths.directory, { recursive: true, mode: 0o700 })
    const held = yield* readServerLock(paths)
    if (Option.isSome(held) && (yield* host.isAlive(held.value))) return false
    if (Option.isSome(held)) yield* fs.remove(paths.serverLock, { force: true })
    return yield* fs.writeFileString(paths.serverLock, JSON.stringify({ pid: host.pid }), { flag: 'wx', mode: 0o600 }).pipe(
      Effect.as(true),
      Effect.catchIf(alreadyExists, () => Effect.succeed(false)),
    )
  })

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** A JSON number of milliseconds from the environment, when it is a whole non-negative value. */
const millisOf = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === '') return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

export interface SharedServerSettings {
  /** Exit once no project is loaded and no session is open for this long. */
  readonly idleMs: number
  /** Unload a project after its connections, sessions and runs have been idle for this long. */
  readonly projectIdleMs: number
  /** How many project runtimes may be loaded at once; one more attach is refused with a hint. */
  readonly maxProjects: number
  /** How long a closed terminal's session waits for `server.detach` before its runs are interrupted. */
  readonly graceMs: number
}

/** Defaults from plans/03: idle exit 5 min, project unload 10 min, at most 16 project runtimes. */
const defaults: SharedServerSettings = { idleMs: 5 * 60_000, projectIdleMs: 10 * 60_000, maxProjects: 16, graceMs: 10_000 }

const SettingsFile = Schema.fromJsonString(Schema.Struct({ cli: Schema.optionalKey(CliFileSettings) }))

/**
 * What the daemon reads once, at start: `cli.sharedServer*` from `<home>/config.json`, overridden by
 * `MAOCODE_SHARED_SERVER_IDLE_MS` / `_PROJECT_IDLE_MS` / `_GRACE_MS` for tests (the settings apply on restart, so a
 * running daemon keeps its own values). An unreadable config is not fatal: the defaults run, like a plain `mao`.
 */
const readSettings = (options: { readonly home: string; readonly env: Readonly<Record<string, string | undefined>> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const text = yield* fs.readFileString(path.join(options.home, 'config.json')).pipe(Effect.catchIf(isMissing, () => Effect.succeed(undefined)))
    const cli = Option.match(text === undefined ? Option.none() : Schema.decodeUnknownOption(SettingsFile)(text), {
      onNone: () => undefined,
      onSome: file => file.cli,
    })
    const minutes = (value: number | undefined, fallback: number) => (value === undefined ? fallback : value * 60_000)
    return {
      idleMs: millisOf(options.env['MAOCODE_SHARED_SERVER_IDLE_MS']) ?? minutes(cli?.sharedServerIdleMinutes, defaults.idleMs),
      projectIdleMs: millisOf(options.env['MAOCODE_SHARED_SERVER_PROJECT_IDLE_MS']) ?? minutes(cli?.sharedServerProjectIdleMinutes, defaults.projectIdleMs),
      maxProjects: cli?.sharedServerMaxProjects ?? defaults.maxProjects,
      graceMs: millisOf(options.env['MAOCODE_SHARED_SERVER_GRACE_MS']) ?? defaults.graceMs,
    } satisfies SharedServerSettings
  })

/** How often the maintenance tick runs: five seconds, or half the shortest idle window when a test shrinks one. */
const tickIntervalOf = (settings: SharedServerSettings) =>
  Duration.millis(Math.min(5_000, Math.max(50, Math.floor(Math.min(settings.idleMs, settings.projectIdleMs) / 2))))

/** One empty slot directory's cleanup: only when this daemon still owns it (a newer daemon may have taken the slot). */
const releaseServer = (paths: SlotPaths) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const host = yield* Host
    const held = yield* readServerLock(paths)
    if (Option.isNone(held) || held.value !== host.pid) return
    yield* fs.remove(paths.serverFile, { force: true })
    yield* fs.remove(paths.token, { force: true })
    // The directory holds this daemon's log and lock: everything in it is ours.
    yield* fs.remove(paths.directory, { recursive: true, force: true })
  }).pipe(Effect.catchCause(cause => Effect.logWarning('shared server: could not remove its slot files; remove them by hand', cause)))

export interface RunDaemonOptions {
  readonly home: string
  readonly build: string
  readonly envKey: string
  readonly paths: SlotPaths
  readonly env: Readonly<Record<string, string | undefined>>
  readonly settings: SharedServerSettings
}

/**
 * The daemon: one loopback listener with the `?project=` router, one runtime per project booted on first attach and
 * unloaded when idle, and the slot files a terminal uses to find it. It exits when no project is loaded and no session
 * is open for the idle window, when its home or slot is gone, or when another pid owns its lock (plans/03-harness.md
 * "Shared kernel for terminal sessions", §2.3, §2.4, §2.8).
 */
export const runDaemon = (options: RunDaemonOptions): Effect.Effect<number, unknown, CliRequirements | Scope.Scope> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const host = yield* Host
    const owned = yield* claimServer(options.paths)
    if (!owned) return 0
    const token = hex(SecureRandom.randomBytesUnsafe(32))
    yield* fs.writeFileString(options.paths.token, token, { mode: 0o600 })
    const sessions = yield* makeSessionRegistry
    const draining = yield* SubscriptionRef.make(false)
    const drain = Effect.gen(function* () {
      yield* SubscriptionRef.set(draining, true)
      yield* fs
        .writeFileString(options.paths.draining, '', { mode: 0o600 })
        .pipe(
          Effect.catchCause(cause =>
            Effect.logWarning("shared server: could not write the slot's draining file; terminals still see it draining through server.info", cause),
          ),
        )
    })
    const runtimes = yield* makeProjectRuntimes({
      pid: host.pid,
      build: options.build,
      token,
      maxProjects: options.settings.maxProjects,
      projectIdleMs: options.settings.projectIdleMs,
      graceMs: options.settings.graceMs,
      draining,
      sessions,
      home: options.home,
      // Read per project boot, so `mao server reload <project>` applies an edited script instead of the daemon's snapshot.
      scriptedModelFile: options.env['MAOCODE_SCRIPTED_MODEL'],
      drain,
    })
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1', websocket: { clientTracking: false } })
    // The daemon answers `server.info`, `server.drain`, `server.reload` and `server.unload` itself, so a command with no
    // project of its own (`mao server status|stop|restart|reload|unload`) never boots a runtime to reach them.
    const daemonInfo: Effect.Effect<ServerInfo> = Effect.gen(function* () {
      return {
        pid: host.pid,
        build: options.build,
        sessions: sessions.count(),
        projects: yield* runtimes.list,
        draining: SubscriptionRef.getUnsafe(draining),
      }
    })
    const router: SharedServerRouterOptions = { runtimes, token, daemon: { info: daemonInfo, drain } }
    yield* server.serve(makeSharedServerRouter(router))
    const address = HttpServer.formatAddress(server.address)
    const startedAt = yield* Clock.currentTimeMillis
    const serverFile: ServerFile = {
      schema: 2,
      pid: host.pid,
      // Without `?project=`: one daemon serves every project, and a client appends the project it wants.
      url: address,
      build: options.build,
      builtAt: builtAtOf(options.build) ?? null,
      envKey: options.envKey,
      startedAt,
    }
    // Written last: its presence is readiness, and the token is already on disk for the clients that read it.
    yield* writeAtomic({ file: options.paths.serverFile, text: JSON.stringify(serverFile) })
    yield* fs.remove(options.paths.startLock, { force: true })
    const emptySince = yield* Ref.make(Option.none<number>())
    const shouldStop = Effect.gen(function* () {
      const held = yield* readServerLock(options.paths)
      if (Option.isNone(held) || held.value !== host.pid) return true
      if (!(yield* fs.exists(options.paths.directory))) return true
      if (!(yield* fs.exists(options.home))) return true
      // `loaded` counts a project whose boot is in flight too: it registers only once booted, and a boot longer than the
      // idle window used to end the process under the attach that asked for it.
      const busy = (yield* runtimes.loaded).length > 0 || sessions.count() > 0
      const at = yield* Clock.currentTimeMillis
      if (busy) {
        yield* Ref.set(emptySince, Option.none())
        return false
      }
      const since = yield* Ref.get(emptySince)
      if (Option.isNone(since)) {
        yield* Ref.set(emptySince, Option.some(at))
        return false
      }
      const idleFor = at - since.value
      // Draining: exit as soon as nothing is loaded or attached, whatever the idle window (plan §2.9).
      return idleFor >= (SubscriptionRef.getUnsafe(draining) ? 0 : options.settings.idleMs)
    })
    const tick = Effect.gen(function* () {
      yield* runtimes.unloadIdle.pipe(Effect.catchCause(cause => Effect.logWarning('shared server: idle unload failed; projects stay loaded', cause)))
      return yield* shouldStop
    })
    yield* Stream.tick(tickIntervalOf(options.settings)).pipe(
      Stream.mapEffect(() => tick),
      Stream.takeUntil(stop => stop),
      Stream.runDrain,
      Effect.ensuring(releaseServer(options.paths)),
    )
    return 0
  })

/** The `server run` handler: resolves this process's slot and runs the daemon in it. */
export const runServer = (): Effect.Effect<number, CliFailure, CliRequirements> =>
  Effect.gen(function* () {
    const host = yield* Host
    const env = yield* host.env
    const path = yield* Path.Path
    const { home } = yield* runtimePaths({ project: null }).pipe(Effect.mapError(cliErrors.renderError))
    // One daemon serves every project of one home (a second home gets its own): the home is what tells two of them apart,
    // and `mao daemon` is what tells it apart from the terminals attached to it.
    titleProcess(`mao daemon ${path.basename(home)}`)
    const build = yield* buildKey
    const key = yield* homeKey(home)
    const environmentKey = yield* envKey({ key, env })
    const paths = yield* slotPaths({ home, build, envKey: environmentKey })
    const settings = yield* readSettings({ home, env })
    return yield* runDaemon({ home, build, envKey: environmentKey, paths, env, settings })
  }).pipe(
    Effect.scoped,
    Effect.mapError(cliErrors.renderError),
    // The CLI keeps INFO out of a person's terminal; the daemon's stderr is its slot log, where a boot or an unload is the
    // record `mao server status` points at, so it logs INFO again.
    Effect.provideService(References.MinimumLogLevel, 'Info'),
  )
