/**
 * The commands a host needs for the unit tests that skip without them (`jq`: the ci-provider and council-seats tests,
 * `git`: the references tests, `bun`: the CLI's release binary). A test that starts skipping on a missing command adds it
 * here, once: every shard host is asked with its load, `shards.note` names what a host of the run lacks, and
 * `setup-lander.ts` says it while the host is set up. A missing command never refuses a gate.
 */
const names = ['bun', 'git', 'jq']

const mark = 'lacks='

/** Prints one word, `lacks=` and each missing command followed by a comma. `path` goes before the shell's own PATH. */
const probe = (path = '') =>
  `${path === '' ? '' : `export PATH="${path}":$PATH; `}printf ${mark}; for c in ${names.join(' ')}; do command -v $c >/dev/null 2>&1 || printf %s, $c; done`

/** The missing commands in a probe's output, or `undefined` when it holds no answer: unknown, not complete. */
const read = (output: string): ReadonlyArray<string> | undefined =>
  output
    .split(/\s+/u)
    .find(word => word.startsWith(mark))
    ?.slice(mark.length)
    .split(',')
    .filter(Boolean)

/** `; missing commands: jq on emi, bun git on m1`, or nothing. */
const note = (input: { readonly missing: Readonly<Record<string, ReadonlyArray<string>>>; readonly hosts: ReadonlyArray<string> }) => {
  const named = [...new Set(input.hosts)].flatMap(host => {
    const commands = input.missing[host] ?? []

    return commands.length === 0 ? [] : [`${commands.join(' ')} on ${host}`]
  })

  return named.length === 0 ? '' : `; missing commands: ${named.join(', ')}`
}

export const HostCommands = { names, note, probe, read }
