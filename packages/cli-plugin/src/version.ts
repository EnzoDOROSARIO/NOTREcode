import { Context } from 'effect'

/**
 * The version of the `notre` build running the command (`0.0.2`), the same one `notre --version` prints. A command that names
 * a release asset — `notre assist`'s one-liner downloads `notre-<target>` for this version — must use the version this binary
 * was built from, never the plugin package's own, so the CLI provides it once.
 */
export const CliVersion = Context.Reference<string>('notrecode/cli/version', { defaultValue: () => '' })
