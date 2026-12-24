/**
 * The commands a host needs for the unit tests that skip without them (`jq`: the ci-provider and council-seats tests,
 * `git`: the references tests, `bun`: the CLI's release binary). A test that starts skipping on a missing command adds it
 * here, once: every shard host is asked with its load, `shards.note` names what a host of the run lacks, and
 * `setup-lander.ts` says it while the host is set up. A missing command never refuses a gate.
 */
const names = ['bun', 'git', 'jq']

const mark = 'lacks='

/** The one-minute load and the free memory in GiB, on Linux and on a Mac (no `/proc` there; `LC_ALL`: a French Mac says 9,5). */
const load = `$(cut -d" " -f1 /proc/loadavg 2>/dev/null || LC_ALL=C sysctl -n vm.loadavg | awk '{print $2}')`
const memory =
  `$(if [ -r /proc/meminfo ]; then awk '/MemAvailable/{print int($2/1048576)}' /proc/meminfo; else ` +
  `vm_stat | awk '/page size of/{size=$8} /^Pages (free|inactive|speculative)/{pages+=$NF} END{print int(pages*size/1073741824)}'; fi)`

const diskMark = 'disk='

/** Prints one word, `disk=` and the free space of the home folder's disk in GiB: the shard folders are under it. */
const disk = `${diskMark}$(df -Pk "$HOME" | awk 'NR==2{print int($4/1048576)}')`

/** The free GiB in a probe's output, or `undefined` when it holds no number: unknown, not full. */
const readDisk = (output: string): number | undefined => {
  const free = /(?:^|\s)disk=(\d+)(?:\s|$)/u.exec(output)?.[1]

  return free === undefined ? undefined : Number(free)
}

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

export const HostCommands = { disk, load, memory, names, note, probe, read, readDisk }
