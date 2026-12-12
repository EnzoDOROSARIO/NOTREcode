import { Flag } from 'effect/cli'
import { Option } from 'effect'

/** Where a call runs: this process's own runtime, or the installation's running `notre serve`. */
export type RemoteTarget = { readonly _tag: 'Local' } | { readonly _tag: 'Remote'; readonly url: string | undefined; readonly server?: string | undefined }

/**
 * The `--remote` / `--remote-url` / `--server` trio every command that can reach a server accepts, generated or
 * hand-written. It lives here rather than in `exposed/commands.ts` so a hand-written command adds it without importing
 * the generator (plain `effect/cli` data: `--help` stays cheap).
 */
export const remoteFlags = {
  remote: Flag.Boolean('remote').pipe(
    Flag.withDefault(false),
    Flag.withDescription("Call it on this installation's running `notre serve` (server.host:server.port); work it starts keeps running there."),
  ),
  remoteUrl: Flag.optional(Flag.String('remote-url')).pipe(
    Flag.withDescription('Like --remote, at this `notre serve` address (e.g. after `notre serve --port 0`).'),
  ),
  server: Flag.optional(Flag.String('server')).pipe(
    Flag.withDescription('Like --remote, at a server `notre servers add` paired: its address and its own token, never this installation’s first one.'),
  ),
}

/** What those flags name: a named server, an explicit URL, or `--remote`; all three are a remote call. */
export const targetOf = (flags: {
  readonly remote: boolean
  readonly remoteUrl: Option.Option<string>
  readonly server?: Option.Option<string> | undefined
}): RemoteTarget => {
  const server = flags.server === undefined ? undefined : Option.getOrUndefined(flags.server)
  const url = Option.getOrUndefined(flags.remoteUrl)
  if (!flags.remote && url === undefined && server === undefined) return { _tag: 'Local' }
  return server === undefined ? { _tag: 'Remote', url } : { _tag: 'Remote', url, server }
}
