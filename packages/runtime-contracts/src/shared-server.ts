import { Context, type Option } from 'effect'

/**
 * What a `shell.environment` implementation needs from a shared server: the environments its terminals hold. A project
 * runtime serves every terminal attached to it, so the environment a tool starts from belongs to the calling thread, and
 * the daemon is the only one that knows which terminal that is.
 *
 * The tag lives in a package, not in the CLI: the implementation is `@notrecode/tools-core`'s (a plugin must not import the
 * CLI, and the CLI must not import a plugin), so both meet here. A kernel booted without a shared server (a one-shot
 * command, the dev web app, a plugin's own test) reads it as absent and keeps the process environment.
 */
export interface SharedServerEnvironmentShape {
  /** The environment of the terminal a thread is bound to, if one bound it. */
  readonly envFor: (thread: string | undefined) => Option.Option<Readonly<Record<string, string>>>
  /** The allowlist subset of the session that booted a project, if a session booted it. */
  readonly projectEnv: (project: string | undefined) => Option.Option<Readonly<Record<string, string>>>
}

export class SharedServerEnvironment extends Context.Service<SharedServerEnvironment, SharedServerEnvironmentShape>()(
  'notrecode/runtime-contracts/SharedServerEnvironment',
) {}
