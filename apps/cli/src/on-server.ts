import { Config, Effect, Option, Path, Schema } from 'effect'
import { installationHomeOf } from '@notrecode/runtime-contracts/cli-settings'
import type { CliServerRoute } from '@notrecode/runtime-contracts/exposure-presentation'
import type { CliFailure } from './errors.ts'
import type { CliRequirements } from './runtime.ts'
import { ServerHttp, type ServerTarget } from './server-call.ts'
import { TurnClaim } from './turn-claim.ts'
import { version } from './version.ts'

/**
 * Reaching the installation's running server without booting a runtime, shared by the generated commands and `notre ops
 * run`. Only types are imported statically: a thin client's bundle must never contain a project runtime.
 */

const InputFields = Schema.Record(Schema.String, Schema.Unknown)
type InputFields = typeof InputFields.Type

/**
 * Whether this home's running server must receive a local call, as its exposure declares (`CliNaming.server`). A landing
 * is a durable run plus a claimed target: forked into a one-shot `notre` it dies with the process, and the entry it claimed
 * waits for a restart that may never come. An operation that declares nothing stays in this process.
 */
export const ownedCall = (call: { readonly route: CliServerRoute | undefined; readonly input: unknown }) => {
  // `orHere` is a read that may run in either place: `readRoute` (`./shared-server/query-target.ts`) picks it.
  if (call.route === undefined || call.route.orHere === true) return false
  const fields = Option.getOrElse(Schema.decodeUnknownOption(InputFields)(call.input), (): InputFields => ({}))
  const only = Object.entries(call.route.only ?? {})
  return (
    (call.route.set ?? []).every(field => fields[field] !== undefined) &&
    only.every(([field, values]) => {
      const value = fields[field]
      return value === undefined || (typeof value === 'string' && values.includes(value))
    })
  )
}

/** A `Remote` target either way: the token-less one reads the installation's server or a paired one, the other already names one. */
export type RemoteCallTarget = {
  readonly _tag: 'Remote'
  readonly url: string | undefined
  readonly server?: string | undefined
  readonly token?: string | undefined
}

const homeVariable = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
    Effect.map(Option.getOrUndefined),
  )

/** The server an explicit target names, built without a runtime: a thin client has none to resolve the installation's. */
const explicitServer = Effect.fn('explicit server')(function* (target: { readonly url: string; readonly token: string }) {
  const server: ServerTarget = { url: target.url.replace(/\/$/u, ''), token: target.token, client: { kind: 'cli', name: 'notre', version } }
  const env = { NOTRECODE_HOME: yield* homeVariable('NOTRECODE_HOME'), HOME: yield* homeVariable('HOME') }
  const home = installationHomeOf({ env, path: yield* Path.Path })
  const turn = yield* TurnClaim.turn(home ?? '')
  if (turn === undefined) return server
  const caller = yield* TurnClaim.claim({
    turn,
    elsewhere: false,
    askAs: as => (operation, input) => ServerHttp.post({ ...server, caller: Effect.succeed(as) }, operation, input),
  })
  const claimed: ServerTarget = { ...server, caller }

  return claimed
})

/**
 * Runs `use` against the installation's running server. Its address and token come from the config files and the secret
 * store (`thinServerTarget`), with no runtime; only a token a backend store keeps (keychain, 1Password) boots the core
 * profile to reach it. `./remote.ts` and `./runtime.ts` are imported on demand so that a thin client's bundle never
 * contains a project runtime: its own target branch below reads no configuration at all.
 */
export const onServer = <A, E = never>(
  target: RemoteCallTarget,
  use: (server: ServerTarget) => Effect.Effect<A, CliFailure | E, CliRequirements>,
): Effect.Effect<A, CliFailure | E, CliRequirements> => {
  if (target.token !== undefined) return Effect.flatMap(explicitServer({ url: target.url ?? '', token: target.token }), use)
  const booted = Effect.flatMap(
    Effect.promise(() => import('./runtime.ts')),
    runtime =>
      runtime.withCoreRuntime(
        ({ runtime: booted }) =>
          Effect.flatMap(
            Effect.promise(() => import('./remote.ts')),
            remote => Effect.flatMap(remote.serverTarget({ url: target.url, server: target.server, config: booted.config }), use),
          ),
        // The server target resolves a `secret:` reference, which only this profile's store can answer.
        { pluginLoad: 'off', secrets: true },
      ),
  )
  return Effect.flatMap(
    Effect.promise(() => import('./remote.ts')),
    remote => Effect.flatMap(remote.thinServerTarget({ url: target.url, server: target.server }), thin => (Option.isSome(thin) ? use(thin.value) : booted)),
  )
}
