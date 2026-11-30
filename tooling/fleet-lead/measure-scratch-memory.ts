/* oxlint-disable antislop/no-export-bag -- one harness module: the parsers, the ownership rule, the totals and the report are imported together by the test and the CLI, and this order's Own list allows no second file. */

/**
 * Memory this harness attributes to one scratch `mao serve` and the processes it started, read from `/proc` before and
 * after one scripted turn. It exists because a large unrelated `MainThread` row, or the sum of every `mao` on the
 * machine, says nothing about this service: only a process the harness spawned, identified by pid *and* start time, and
 * the descendants reachable from it count.
 *
 * Read-only: `stat`, `status` and `smaps_rollup` under the pids it selects. No `environ`, no `cmdline`, and no process
 * another user owns. Two numbers are kept apart on purpose: the resident set of every process double counts the pages
 * they share, while PSS splits each shared page among its mappers, so summed PSS is the closest thing to "how much memory
 * these processes cost" and a PSS the kernel withheld stays unknown instead of becoming zero.
 */

/** A process as `/proc/<pid>/stat` names it: `startTime` is the identity a reused pid does not keep. */
export interface ProcStat {
  readonly pid: number
  readonly ppid: number
  readonly startTime: number
  readonly name: string
}

/** What makes two reads of one pid the same process: a pid is reused, the pair is not. */
export interface ProcessIdentity {
  readonly pid: number
  readonly startTime: number
}

/** One selected process: its identity and lineage, plus the two memory readings `null` keeps apart from zero. */
export interface ProcessMemory {
  readonly stat: ProcStat
  readonly rssBytes: number | null
  readonly pssBytes: number | null
}

/** The fields `/proc/<pid>/smaps_rollup` reports; a line the kernel withheld is `null`, never `0`. */
export interface SmapsRollup {
  readonly rssBytes: number | null
  readonly pssBytes: number | null
  readonly pssAnonBytes: number | null
  readonly pssFileBytes: number | null
}

/** What `/proc/<pid>/status` answers for the two things the harness needs beyond the stat row. */
export interface ProcStatus {
  readonly name: string
  readonly ppid: number
  readonly rssBytes: number | null
}

/** One phase's numbers: a resident sum that double counts shared pages, a PSS sum that does not, and what was hidden. */
export interface Totals {
  readonly processes: number
  readonly rssBytes: number
  readonly pssBytes: number
  /** Pids whose RSS or PSS could not be read: excluded from the sum, never counted as zero. */
  readonly rssUnknown: ReadonlyArray<number>
  readonly pssUnknown: ReadonlyArray<number>
  /** Every field of every process was readable. */
  readonly complete: boolean
}

interface Phase {
  readonly label: string
  readonly totals: Totals
  readonly pids: ReadonlyArray<number>
}

export interface ReportInput {
  readonly host: string
  readonly kernel: string
  readonly root: ProcessIdentity
  readonly phases: ReadonlyArray<Phase>
  /** What the run did, one line each: the turn's run id, the config it booted, and what it could not measure. */
  readonly notes?: ReadonlyArray<string>
}

const numeric = /^\d+$/u

/**
 * One `/proc/<pid>/stat` row. The kernel prints `comm` in parentheses and the process may have put anything in it,
 * spaces and parentheses included, so the row splits at its last `)`. Field 22 of the row (index 18 of what follows the
 * state) is the start time; a row too short to hold it is refused rather than reported with a made-up identity.
 */
export const parseStat = (text: string): ProcStat | undefined => {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 1 || close < open) return undefined
  const pid = Number(text.slice(0, open).trim())
  if (!Number.isInteger(pid)) return undefined
  const rest = text
    .slice(close + 1)
    .trim()
    .split(/\s+/u)
  // rest[0] is field 3 (state) and rest[1] field 4 (ppid); field 22 lands at index 19.
  const ppid = Number(rest[1])
  const startTime = Number(rest[19])
  if (rest.length < 20 || !Number.isInteger(ppid) || !Number.isInteger(startTime)) return undefined
  return { pid, ppid, startTime, name: text.slice(open + 1, close) }
}

/** The `Name:`, `PPid:` and `VmRSS:` lines of `/proc/<pid>/status`; a missing `VmRSS` is unknown, not empty. */
export const parseStatus = (text: string): ProcStatus | undefined => {
  const field = (name: string) => {
    const line = text.split('\n').find(candidate => candidate.startsWith(`${name}:`))
    return line === undefined ? undefined : line.slice(name.length + 1).trim()
  }
  const name = field('Name')
  const ppid = Number(field('PPid'))
  if (name === undefined || !Number.isInteger(ppid)) return undefined
  const rssKb = field('VmRSS')
  return { name, ppid, rssBytes: rssKb === undefined ? null : kilobytes(rssKb) }
}

/** `4096 kB` to bytes; `null` for a line the kernel printed without a number this harness can trust. */
const kilobytes = (value: string): number | null => {
  const match = /^(\d+)\s*kB$/u.exec(value)
  return match === null ? null : Number(match[1]) * 1024
}

/**
 * The rolled-up page smaps of one process. A `/proc/<pid>/smaps_rollup` this user may not read arrives either as nothing
 * or as the rows that leak no mapping (`Rss:` alone); both leave PSS unknown, because zero would claim the process holds
 * no shared memory, which is what a large unrelated row makes a reader believe.
 */
export const parseSmapsRollup = (text: string): SmapsRollup => {
  const field = (name: string) => {
    const line = text.split('\n').find(candidate => candidate.startsWith(`${name}:`))
    return line === undefined ? null : kilobytes(line.slice(name.length + 1).trim())
  }
  return { rssBytes: field('Rss'), pssBytes: field('Pss'), pssAnonBytes: field('Pss_Anon'), pssFileBytes: field('Pss_File') }
}

/**
 * The processes to attribute: the one whose pid *and* start time the harness recorded, then every row whose parent is
 * already in the set and which started after that parent. Names are never consulted — a second `mao serve` on the
 * machine is not this service — and a row that started before the process now holding its parent's pid is a child of the
 * pid's previous owner, not of this one.
 */
export const selectOwned = (root: ProcessIdentity, rows: ReadonlyArray<ProcStat>): ReadonlyArray<ProcStat> => {
  const selected = new Map<number, ProcStat>()
  const first = rows.find(row => row.pid === root.pid && row.startTime === root.startTime)
  if (first === undefined) return []
  selected.set(root.pid, first)
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) {
      if (selected.has(row.pid)) continue
      const parent = selected.get(row.ppid)
      if (parent === undefined || row.startTime < parent.startTime) continue
      selected.set(row.pid, row)
      changed = true
    }
  }
  return [...selected.values()].sort((left, right) => left.pid - right.pid)
}

/** One phase's numbers, with the pids whose reading was withheld kept apart from the sums. */
export const totalsOf = (rows: ReadonlyArray<ProcessMemory>): Totals => {
  const rssUnknown = rows.filter(row => row.rssBytes === null).map(row => row.stat.pid)
  const pssUnknown = rows.filter(row => row.pssBytes === null).map(row => row.stat.pid)
  return {
    processes: rows.length,
    rssBytes: rows.reduce((sum, row) => sum + (row.rssBytes ?? 0), 0),
    pssBytes: rows.reduce((sum, row) => sum + (row.pssBytes ?? 0), 0),
    rssUnknown,
    pssUnknown,
    complete: rssUnknown.length === 0 && pssUnknown.length === 0,
  }
}

/** Bytes as `123.4 MiB`, so a report reads as memory rather than as a digit count. */
const mib = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MiB`

/** The report: one column per phase, the two memory numbers labelled, and every unknown named with its pid. */
export const renderReport = (input: ReportInput): string => {
  const lines = [
    '# scratch server memory',
    '',
    `host    ${input.host}`,
    `kernel  ${input.kernel}`,
    `root    pid ${input.root.pid} start ${input.root.startTime}`,
    '',
    '| phase | processes | resident (RSS, double counts shared pages) | PSS (shared pages divided among mappers) | unreadable |',
    '| ----- | --------- | ----------------------------------------- | ---------------------------------------- | ---------- |',
    ...input.phases.map(phase => {
      const unknown = [...new Set([...phase.totals.rssUnknown, ...phase.totals.pssUnknown])]
      return `| ${phase.label} | ${phase.totals.processes} | ${mib(phase.totals.rssBytes)} | ${mib(phase.totals.pssBytes)} | ${
        unknown.length === 0 ? 'none' : unknown.map(pid => `pid ${pid}`).join(', ')
      } |`
    }),
    '',
    ...input.phases.map(phase => {
      const unknown = [...phase.totals.rssUnknown.map(pid => `pid ${pid} RSS unknown`), ...phase.totals.pssUnknown.map(pid => `pid ${pid} PSS unknown`)]
      return `${phase.label}: pids ${phase.pids.length === 0 ? 'none' : phase.pids.join(', ')}${unknown.length === 0 ? '' : ` — ${unknown.join('; ')}`}`
    }),
    ...(input.notes ?? []).map(note => `- ${note}`),
    '',
    'Limits: PSS is a snapshot, not a peak. Resident is what the kernel holds for the process now, so a page it can drop',
    'is still counted. A process whose smaps_rollup this user may not read counts in the process total and in RSS when',
    'status shows it, and stays unknown in PSS: an unknown is never added as zero. Children that a plugin spawns and',
    'that exit between two samples are invisible, and so is memory a child mapped and unmapped inside one phase.',
    '',
  ]
  return lines.join('\n')
}
