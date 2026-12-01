import { PairedServers, WebServer } from '@maocode/runtime-contracts/servers'
import type { MaocodeConfig } from '@maocode/runtime'
import { Effect, Schema } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'

/**
 * The servers this installation paired, from the `web-app` plugin's own config: the one list `mao servers add` writes and
 * `--server` reads, so a server paired on the CLI also shows in `web.servers` in the web UI. Name, address and a
 * `secret:ALIAS` reference; never a token value.
 *
 * The shape comes from `@maocode/runtime-contracts/servers`, so a `--server` call decodes a pairing without loading the
 * web app: the plugin owns the setting, the contract owns the shape.
 */
/** `http://box:7397/` and `http://box:7397` name one server: what a person pastes keeps or drops the slash. */
export const sameAddress = (left: string, right: string) => left.replace(/\/+$/u, '') === right.replace(/\/+$/u, '')

export const serversOf = (config: MaocodeConfig): Effect.Effect<ReadonlyArray<WebServer>, CliFailure> =>
  Schema.decodeUnknownEffect(PairedServers)(config.plugins.builtin['web-app']?.config ?? {}).pipe(
    Effect.map(options => options.servers ?? []),
    Effect.mapError(error =>
      cliErrors.failure(
        `the configured servers are not a list of {name, url, token}: ${error.message}`,
        "Fix `web-app.servers` with `mao config set web-app.servers '[]'`, then pair the server again with `mao servers add <name> <url> --code <code>`.",
        'config_invalid',
      ),
    ),
  )
