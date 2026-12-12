/**
 * The environment names the maocode→NOTREcode rename changed and that pick *where* an installation keeps its data. The
 * code reads only the new names, so an old name is not a deprecated spelling of the new one: it is a setting nothing
 * reads any more, and a shell, a systemd unit or a CI job still exporting it boots `notre` on the home it did not name.
 *
 * Tonight (2026-12-12) a fleet server did exactly that: `MAOCODE_HOME=/var/lib/maocode` was set, `NOTRECODE_HOME` was
 * not, and the server booted on an empty `$HOME/.notrecode` while every command that was meant to act on the fleet's
 * data acted on nothing. The home it created was the expensive part, so the refusal has to land before any storage
 * exists.
 *
 * One rule, read by the entry points (which refuse before a compile cache or a migration) and by the home resolvers
 * (`installationHomeOf`, `served.ts`'s `installationHome`): a variable in this table that is set while the name
 * NOTREcode reads is not refuses the run with the sentence below, which names the exact fix.
 */
interface RenamedEnvironmentName {
  readonly renamed: string
  readonly current: string
}

/** The names that select a home or a project: what a stale export must not silently move. */
const renamedEnvironmentNames: ReadonlyArray<RenamedEnvironmentName> = [
  { renamed: 'MAOCODE_HOME', current: 'NOTRECODE_HOME' },
  { renamed: 'MAOCODE_PROJECT', current: 'NOTRECODE_PROJECT' },
]

const isSet = (value: string | undefined): boolean => value !== undefined && value !== ''

/**
 * What to print and refuse with when a renamed variable still picks a home or a project and the name NOTREcode reads
 * does not, or `undefined` when the environment is one this build can act on.
 *
 * An empty value counts as unset, the way the resolvers read it: `NOTRECODE_HOME=` in a unit's `Environment=` line is how
 * a person clears a variable, and refusing that would leave no way to say "no home here" without editing the unit.
 */
export const renamedEnvironmentRefusal = (options: { readonly env: Readonly<Record<string, string | undefined>> }): string | undefined => {
  for (const name of renamedEnvironmentNames) {
    if (!isSet(options.env[name.renamed])) continue
    if (isSet(options.env[name.current])) continue
    return `${name.renamed} is set but NOTREcode reads ${name.current}: set ${name.current}=<same path> (or unset ${name.renamed})`
  }
  return undefined
}
