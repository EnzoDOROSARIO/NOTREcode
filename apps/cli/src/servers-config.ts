import { PairedServers, ServerList, serversConfigKey, WebServer } from '@maocode/runtime-contracts/servers'
import type { MaocodeConfig } from '@maocode/runtime'
import { Effect, Schema } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'

/**
 * The `web-app.servers` setting is the one store `mao servers` writes and `--server` reads: the same entries `web.servers`
 * lists and `web.open` signs into, so a server paired on the CLI also shows in the web UI. Name, address and a
 * `secret:ALIAS` reference; never a token value.
 *
 * The shape comes from `@maocode/runtime-contracts/servers`, so a remote call decodes a pairing without loading the web
 * app (the plugin owns the setting; every `--server` call would otherwise pay for it).
 */
export { serversConfigKey }

export type ConfiguredServer = WebServer

const malformed = (reason: string) =>
  cliErrors.failure(
    `the configured servers are not a list of {name, url, token}: ${reason}`,
    `Fix ${serversConfigKey} with \`mao config set ${serversConfigKey} '[]'\`, then pair the server again with \`mao servers add <name> <url> --code <code>\`.`,
    'config_invalid',
  )

/** The servers this installation knows, from the `web-app` plugin's own config (a missing list is none). */
export const serversOf = (config: MaocodeConfig): Effect.Effect<ReadonlyArray<ConfiguredServer>, CliFailure> =>
  Schema.decodeUnknownEffect(PairedServers)(config.plugins.builtin['web-app']?.config ?? {}).pipe(
    Effect.map(options => options.servers ?? []),
    Effect.mapError(error => malformed(error.message)),
  )

/** A value read back from `config.get`: an absent or null setting is an empty list, anything else is decoded strictly. */
export const decodeServers = (value: Schema.Json | null | undefined): Effect.Effect<ReadonlyArray<ConfiguredServer>, CliFailure> => {
  if (value === undefined || value === null) return Effect.succeed([])
  return Schema.decodeUnknownEffect(ServerList)(value).pipe(Effect.mapError(error => malformed(error.message)))
}
