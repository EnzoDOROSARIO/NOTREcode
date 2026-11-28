import { Context } from 'effect'

/**
 * The version of the `mao` build running the command (`0.0.2`), the same one `mao --version` prints. A command that names
 * a release asset — `mao assist`'s one-liner downloads `mao-<target>` for this version — must use the version this binary
 * was built from, never the plugin package's own, so the CLI provides it once.
 */
export const CliVersion = Context.Reference<string>('maocode/cli/version', { defaultValue: () => '' })
