import { Context, Option } from 'effect'

/**
 * TEMPORARY STUB, replaced by chunk B's `sessions.ts` at integration: this carries only the seam chunk C needs, so the
 * workspace typechecks and lints on its own. Chunk B's file declares the same class with the same tag and key (byte for
 * byte), plus `SessionRegistry` and its types; keep chunk B's copy and drop this one.
 *
 * What chunk C's `shell.environment` implementation reads: a thread's bound terminal environment, or the allowlist-only
 * environment of the session that booted a project. Provided by the daemon's project runtimes from `SessionRegistry`.
 */
export class SharedServerEnvironment extends Context.Service<
  SharedServerEnvironment,
  {
    readonly envFor: (thread: string | undefined) => Option.Option<Readonly<Record<string, string>>>
    readonly projectEnv: (project: string | undefined) => Option.Option<Readonly<Record<string, string>>>
  }
>()('maocode/shared-server/SharedServerEnvironment') {}
