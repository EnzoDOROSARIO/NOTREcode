import { ProcessNames } from '@notrecode/processes/names'
import type { OwnerUsage, ThreadUsage } from './contracts.ts'
import { HostParse, type PsRow } from './parse.ts'

/**
 * Who in NOTREcode a process belongs to (golden rule 13): the server itself, the processes supervisor, a process the
 * supervisor runs for a thread, a harness CLI (claude, codex, opencode), a test run, a fleet worker, another `notre`
 * process (a TUI, a REPL, a plugin child), or a plain child the server started. A process none of them started has no
 * owner: it is the person's own.
 */
type OwnerKind = 'server' | 'supervisor' | 'supervised' | 'harness' | 'test' | 'worker' | 'notre' | 'child'

export interface ProcessOwner {
  readonly kind: OwnerKind
  /** In the person's words: `NOTREcode server`, the supervised process's name, `claude`, `vitest`, a `notre` title. */
  readonly label: string
  /** The thread whose call started it, when its starter recorded one; null when nobody did (unknown, not "no thread"). */
  readonly thread: string | null
}

/** One process the supervisor runs, as `processes.list` records it. */
export interface SupervisedProcess {
  readonly pid: number
  readonly name: string
  readonly thread: string | null
}

/** One harness CLI an agent runtime started for a thread, as `harness.processes` records it. */
export interface RecordedHarness {
  readonly pid: number
  readonly agent: string
  readonly thread: string
}

const harnesses = ['claude', 'codex', 'opencode'] as const
const testRunners = ['vitest', 'playwright', 'jest'] as const

/** A harness CLI or a test runner by the program it runs, or the script node runs; anything else is undefined. */
const classify = (command: string): ProcessOwner | undefined => {
  const words = command.split(/\s+/u).slice(0, 3)
  const names = words.map(word => (word.split('/').at(-1) ?? word).replace(/\.(m?js|cjs)$/u, ''))
  const harness = harnesses.find(name => names.includes(name))
  if (harness !== undefined) return { kind: 'harness', label: harness, thread: null }
  const runner = testRunners.find(name => names.includes(name) || command.includes(`/node_modules/${name}/`))
  if (runner !== undefined) return { kind: 'test', label: runner, thread: null }
  return undefined
}

/** A process notrecode titled itself (`titleProcess`): the supervisor, a worker, or another `notre` command. */
const titled = (command: string): ProcessOwner | undefined => {
  if (!/^notre\s/u.test(command)) return undefined
  if (/^notre supervisor\b/u.test(command)) return { kind: 'supervisor', label: command, thread: null }
  if (/^notre worker\b/u.test(command)) return { kind: 'worker', label: command, thread: null }
  return { kind: 'notre', label: command, thread: null }
}

/**
 * Each process's owner, by walking the process tree from the roots notrecode is known to start: this server (`selfPid`),
 * the supervisor and the processes it records, workers and other `notre` titles. A child inherits its parent's owner
 * unless it is a harness CLI or a test runner itself; a server's plain child is `child` under its own title or program.
 * A harness CLI or a test runner outside those trees is the person's own, like any other process.
 */
const attributeOwners = (options: {
  readonly rows: ReadonlyArray<PsRow>
  readonly selfPid: number
  readonly supervised: ReadonlyArray<SupervisedProcess>
  /** The pids of the probes this reading ran (`ps`, `df`…): the server's own sampling, so they count as the server. */
  readonly probes: ReadonlySet<number>
  readonly harnesses: ReadonlyArray<RecordedHarness>
}): ReadonlyMap<number, ProcessOwner> => {
  const children = new Map<number, Array<PsRow>>()
  for (const row of options.rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row])
  const supervised = new Map(options.supervised.map(entry => [entry.pid, entry]))
  const recorded = new Map(options.harnesses.map(entry => [entry.pid, entry]))
  const owners = new Map<number, ProcessOwner>()

  const ownerOf = (row: PsRow, parent: ProcessOwner | undefined): ProcessOwner | undefined => {
    if (row.pid === options.selfPid || options.probes.has(row.pid)) return { kind: 'server', label: 'NOTREcode server', thread: null }
    const record = supervised.get(row.pid)
    if (record !== undefined) return { kind: 'supervised', label: ProcessNames.displayName(record.name), thread: ProcessNames.threadOf(record) }
    const harness = recorded.get(row.pid)
    if (harness !== undefined) return { kind: 'harness', label: harness.agent, thread: harness.thread }
    // A harness CLI or a test run is named only under this installation's server or supervisor: the person's own
    // `claude` is theirs, and one under a worker or another `notre` process belongs to that process.
    const harnessOrTest = parent === undefined || parent.kind === 'worker' || parent.kind === 'notre' ? undefined : classify(row.command)
    // A CLI a thread's process started is that thread's: its cost belongs on the thread's row.
    if (harnessOrTest !== undefined) return { ...harnessOrTest, thread: parent?.thread ?? null }
    const title = titled(row.command)
    // A `notre` child of something notrecode owns (a plugin child of the server) belongs to that owner, not to itself.
    if (title !== undefined && (title.kind !== 'notre' || parent === undefined)) return title
    if (parent === undefined) return undefined
    if (parent.kind === 'server') return { kind: 'child', label: HostParse.programName(row.command), thread: null }
    if (parent.kind === 'supervisor') return { kind: 'supervised', label: HostParse.programName(row.command), thread: null }
    return parent
  }

  // Depth-first from every root (a process whose parent is not listed, or itself), so a cycle a racing `ps` prints is
  // never entered: a process in a cycle has a listed parent and is reached from no root.
  const listed = new Set(options.rows.map(row => row.pid))
  const roots = options.rows.filter(row => !listed.has(row.ppid) || row.ppid === row.pid)
  const stack: Array<{ readonly row: PsRow; readonly parent: ProcessOwner | undefined }> = roots.map(row => ({ row, parent: undefined }))
  const seen = new Set<number>()
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next.row.pid)) continue
    seen.add(next.row.pid)
    const owner = ownerOf(next.row, next.parent)
    if (owner !== undefined) owners.set(next.row.pid, owner)
    for (const child of children.get(next.row.pid) ?? []) if (child.pid !== next.row.pid) stack.push({ row: child, parent: owner })
  }
  return owners
}

const otherInstallations: ProcessOwner = { kind: 'notre', label: 'Other notrecode installations', thread: null }

/**
 * What notrecode causes, one row per owner, heaviest first. Every `notre` process outside this server's tree is another
 * installation's (a second server, its TUI, a REPL) or one this one cannot tell apart from those: its title names no
 * installation, so they share one row instead of one row per title.
 */
const ownerUsage = (options: { readonly rows: ReadonlyArray<PsRow>; readonly owners: ReadonlyMap<number, ProcessOwner> }) => {
  const usage = new Map<string, OwnerUsage>()
  for (const row of options.rows) {
    const found = options.owners.get(row.pid)
    if (found === undefined) continue
    const owner = found.kind === 'notre' ? otherInstallations : found
    const key = `${owner.kind}\u0000${owner.label}\u0000${owner.thread ?? ''}`
    const sum = usage.get(key)
    usage.set(key, {
      owner,
      processes: (sum?.processes ?? 0) + 1,
      cpuPercent: (sum?.cpuPercent ?? 0) + row.cpuPercent,
      memoryBytes: (sum?.memoryBytes ?? 0) + row.memoryBytes,
    })
  }
  return [...usage.values()].sort((left, right) => right.cpuPercent - left.cpuPercent || right.memoryBytes - left.memoryBytes)
}

/**
 * What each thread causes (Chrome's task manager: one row per tab, the sum of its processes), heaviest first: every
 * process whose owner names the thread that started it. A process no starter tied to a thread is left out (unknown).
 */
const threadUsage = (options: { readonly rows: ReadonlyArray<PsRow>; readonly owners: ReadonlyMap<number, ProcessOwner> }) => {
  const usage = new Map<string, Omit<ThreadUsage, 'title'>>()
  for (const row of options.rows) {
    const thread = options.owners.get(row.pid)?.thread ?? null
    if (thread === null) continue
    const sum = usage.get(thread)
    usage.set(thread, {
      thread,
      processes: (sum?.processes ?? 0) + 1,
      cpuPercent: (sum?.cpuPercent ?? 0) + row.cpuPercent,
      memoryBytes: (sum?.memoryBytes ?? 0) + row.memoryBytes,
    })
  }
  return [...usage.values()].sort((left, right) => right.cpuPercent - left.cpuPercent || right.memoryBytes - left.memoryBytes)
}

/**
 * What a person may end from the dashboard: what this server started (its children, harness CLIs, test runs) and what
 * the supervisor runs for a thread. Never the server or a supervisor, and never a worker or another `notre` process: their
 * title says notrecode, not which installation, so ending one could stop somebody else's work.
 */
const endable: ReadonlySet<OwnerKind> = new Set(['supervised', 'harness', 'test', 'child'])

const killable = (owner: ProcessOwner | undefined): boolean => owner !== undefined && endable.has(owner.kind)

export const HostOwners = { attribute: attributeOwners, usage: ownerUsage, threads: threadUsage, killable }
