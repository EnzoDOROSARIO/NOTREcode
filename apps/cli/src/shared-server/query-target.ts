import { Host } from '@maocode/host'
import { CliFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { projectPath } from '../project.ts'
import { buildKey } from './build-id.ts'
import { envKey } from './environment.ts'
import { installationHome, sharedServerMode } from './setting.ts'
import { decodeServerFile, slotPaths } from './slot.ts'

const ConfigFile = Schema.fromJsonString(Schema.Struct({ cli: Schema.optionalKey(CliFileSettings) }))

/** The address and token of a running shared daemon, with `?project=` naming this command's project. */
export interface DaemonQueryTarget {
  readonly url: string
  readonly token: string
}

const readText = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file)
  }).pipe(Effect.option)

/**
 * The shared daemon a one-shot query may read through instead of booting a runtime, or `None`: `cli.queriesViaDaemon`
 * is on (off by default: plans/03-harness.md keeps one-shot commands in-process until the owner decides otherwise), the
 * shared server is not `off`, the invocation asks for the boot the daemon runs (no `--safe`, profile or LKG rollback),
 * and a daemon of this exact build, home and secret set already published its slot. Nothing is started and nothing is
 * written: no key, no slot, no daemon; the caller falls back in-process when the call cannot reach it.
 */
export const daemonQueryTarget: Effect.Effect<Option.Option<DaemonQueryTarget>, never, FileSystem.FileSystem | Path.Path> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const env = { ...(yield* host.env) }
  const configuredHome = yield* Config.option(Config.String('MAOCODE_HOME'))
  const configuredUserHome = yield* Config.option(Config.String('HOME'))
  if (Option.isSome(configuredHome)) env.MAOCODE_HOME = configuredHome.value
  if (Option.isSome(configuredUserHome)) env.HOME = configuredUserHome.value
  const home = installationHome(env, path)
  if (home === undefined) return Option.none()
  const settings = Option.flatMap(yield* readText(path.join(home, 'config.json')), text =>
    Option.fromNullishOr(Option.getOrUndefined(Schema.decodeUnknownOption(ConfigFile)(text))?.cli),
  )
  if (!Option.exists(settings, cli => cli.queriesViaDaemon === true)) return Option.none()
  const otherBoot = yield* Effect.forEach(['MAOCODE_SAFE', 'MAOCODE_PROFILE', 'MAOCODE_LKG_ID'], name =>
    Config.option(Config.String(name)).pipe(Effect.map(value => Option.exists(value, text => text.trim().length > 0))),
  )
  if (otherBoot.some(Boolean)) return Option.none()
  const mode = sharedServerMode({
    env: Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_SHARED_SERVER'))),
    file: Option.getOrUndefined(settings)?.sharedServer,
  })
  if (mode === 'off') return Option.none()
  // The slot name derives from the home's key; a home with no key has never run a daemon, and a read never creates one.
  const key = yield* fs.readFile(path.join(home, 'servers', 'key')).pipe(Effect.option)
  if (Option.isNone(key) || key.value.length !== 32) return Option.none()
  const paths = yield* slotPaths({ home, build: yield* buildKey, envKey: yield* envKey({ key: key.value, env }) })
  const server = Option.flatMap(yield* readText(paths.serverFile), text =>
    Option.flatMap(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text), decodeServerFile),
  )
  const token = Option.filter(
    Option.map(yield* readText(paths.token), text => text.trim()),
    text => text.length > 0,
  )
  const project = yield* Effect.flatMap(projectPath, cwd => fs.realPath(cwd)).pipe(Effect.option)
  if (Option.isNone(server) || Option.isNone(token) || Option.isNone(project)) return Option.none()
  return Option.some({ url: `${server.value.url}?project=${encodeURIComponent(project.value)}`, token: token.value })
}).pipe(Effect.orElseSucceed(() => Option.none<DaemonQueryTarget>()))
