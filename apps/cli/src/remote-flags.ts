import { Flag } from 'effect/cli'
import { Option } from 'effect'

/** Where a call runs: this process's own runtime, or the installation's running `mao serve`. */
export type RemoteTarget = { readonly _tag: 'Local' } | { readonly _tag: 'Remote'; readonly url: string | undefined }

/**
 * The `--remote` / `--remote-url` pair every command that can reach a server accepts, generated or hand-written. It
 * lives here rather than in `exposed/commands.ts` so a hand-written command adds it without importing the generator
 * (plain `effect/cli` data: `--help` stays cheap).
 */
export const remoteFlags = {
  remote: Flag.Boolean('remote').pipe(
    Flag.withDefault(false),
    Flag.withDescription("Call it on this installation's running `mao serve` (server.host:server.port); work it starts keeps running there."),
  ),
  remoteUrl: Flag.optional(Flag.String('remote-url')).pipe(
    Flag.withDescription('Like --remote, at this `mao serve` address (e.g. after `mao serve --port 0`).'),
  ),
}

/** The target those two flags name: `--remote-url <url>` is itself a remote call, so both count. */
export const targetOf = (flags: { readonly remote: boolean; readonly remoteUrl: Option.Option<string> }): RemoteTarget =>
  flags.remote || Option.isSome(flags.remoteUrl) ? { _tag: 'Remote', url: Option.getOrUndefined(flags.remoteUrl) } : { _tag: 'Local' }
