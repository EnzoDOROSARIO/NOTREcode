import { ProcessNames } from '@notrecode/processes/names'
import type { OwnerUsage, ThreadUsage } from './contracts.ts'
import { HostParse, type PsRow } from './parse.ts'

/**
 * Who in NOTREcode a process belongs to (golden rule 13): the server itself, the processes supervisor, a process the
 * supervisor runs for a thread, a harness CLI (claude, codex, opencode), the helper that keeps one alive across server
 * restarts, a test run, a fleet worker, another `notre` process (a TUI, a REPL), or a plain child the server started. A
 * process none of them started has no owner: it is the person's own.
 */
type OwnerKind = 'server' | 'supervisor' | 'supervised' | 'harness' | 'helper' | 'test' | 'worker' | 'notre' | 'child'

export interface ProcessOwner {
  readonly kind: OwnerKind
  /** In the person's words: `NOTREcode server`, the supervised process's name, `claude`, `vitest`, a worker's title. */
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
/** Every program an agent runtime starts, for an agent no runtime has recorded and no session helper keeps. */
const agentPrograms: ReadonlySet<string> = new Set([...harnesses, 'vibe', 'copilot', 'pi', 'agy', 'cmd'])

/** The program a command runs, or the script node or a shell runs: its first words without folder and extension. */
const programWords = (command: string): ReadonlyArray<string> =>
  command
    .split(/\s+/u)
    .slice(0, 3)
    .map(word => (word.split('/').at(-1) ?? word).replace(/\.(m?js|cjs)$/u, ''))

/** A harness CLI or a test runner by the program it runs, or the script node runs; anything else is undefined. */
const classify = (command: string): ProcessOwner | undefined => {
  const names = programWords(command)
  const harness = harnesses.find(name => names.includes(name))
  if (harness !== undefined) return { kind: 'harness', label: harness, thread: null }
  const runner = testRunners.find(name => names.includes(name) || command.includes(`/node_modules/${name}/`))
  if (runner !== undefined) return { kind: 'test', label: runner, thread: null }
  return undefined
}

/**
 * The installation home a session helper names in its title: `notre keeper <run> for <home>`, or the native helper's
 * `<path>/native-keeper <run> for <home>`.
 */
const helperHome = (command: string): string | undefined => /^(?:notre keeper|(?:.*\/)?native-keeper) \S+ for (.+)$/u.exec(command)?.[1]

/**
 * Every `notre` process outside this server's tree that is not this installation's helper: another installation's, or one
 * whose title names no installation (a TUI, a REPL). They share one label, so the row a person presses lists them.
 */
const otherNotre: ProcessOwner = { kind: 'notre', label: 'Other notrecode processes', thread: null }

/** A process notrecode titled itself (`titleProcess`): the supervisor, a worker, or another `notre` command. */
const titled = (command: string): ProcessOwner | undefined => {
  if (!/^notre\s/u.test(command) && helperHome(command) === undefined) return undefined
  if (/^notre supervisor\b/u.test(command)) return { kind: 'supervisor', label: command, thread: null }
  if (/^notre worker\b/u.test(command)) return { kind: 'worker', label: command, thread: null }
  return otherNotre
}

/**
 * Each process's owner, by walking the process tree from the roots notrecode is known to start: this server (`selfPid`),
 * the supervisor and the processes it records, this installation's session helpers, workers and other `notre` titles. A
 * helper outlives the server that started it, so its title places it, never its parent. A child inherits its parent's owner
 * unless it is a harness CLI or a test runner itself; a server's plain child is `child` under its own title or program.
 * A harness CLI or a test runner outside those trees is the person's own, like any other process.
 */
const attributeOwners = (options: {
  readonly rows: ReadonlyArray<PsRow>
  readonly selfPid: number
  /** This installation's home, which its session helpers name in their title; null when unknown (a fleet worker). */
  readonly home: string | null
  readonly supervised: ReadonlyArray<SupervisedProcess>
  /** The pids of the probes this reading ran (`ps`, `df`…): the server's own sampling, so they count as the server. */
  readonly probes: ReadonlySet<number>
  readonly harnesses: ReadonlyArray<RecordedHarness>
}): ReadonlyMap<number, ProcessOwner> => {
  const children = new Map<number, Array<PsRow>>()
  for (const row of options.rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row])
  const supervised = new Map(options.supervised.map(entry => [entry.pid, entry]))
  const recorded = new Map(options.harnesses.map(entry => [entry.pid, entry]))
  // The thread of the CLI a helper keeps is the helper's too.
  const helperThreads = new Map(
    options.rows.flatMap(row => {
      const harness = recorded.get(row.pid)
      return harness === undefined ? [] : [[row.ppid, harness.thread] as const]
    }),
  )
  const owners = new Map<number, ProcessOwner>()

  const ownerOf = (row: PsRow, parent: ProcessOwner | undefined): ProcessOwner | undefined => {
    if (row.pid === options.selfPid || options.probes.has(row.pid)) return { kind: 'server', label: 'NOTREcode server', thread: null }
    const record = supervised.get(row.pid)
    if (record !== undefined) return { kind: 'supervised', label: ProcessNames.displayName(record.name), thread: ProcessNames.threadOf(record) }
    const harness = recorded.get(row.pid)
    if (harness !== undefined) return { kind: 'harness', label: harness.agent, thread: harness.thread }
    if (options.home !== null && helperHome(row.command) === options.home)
      return { kind: 'helper', label: 'Agent session helpers', thread: helperThreads.get(row.pid) ?? null }
    // A harness CLI or a test run is named only under this installation's server, supervisor or helpers: the person's own
    // `claude` is theirs, and one under a worker or another `notre` process belongs to that process.
    const harnessOrTest = parent === undefined || parent.kind === 'worker' || parent.kind === 'notre' ? undefined : classify(row.command)
    // A CLI a thread's process started is that thread's: its cost belongs on the thread's row.
    if (harnessOrTest !== undefined) return { ...harnessOrTest, thread: parent?.thread ?? null }
    const title = titled(row.command)
    // A `notre` child of something notrecode owns (a plugin child of the server) belongs to that owner, not to itself.
    if (title !== undefined && (title.kind !== 'notre' || parent === undefined)) return title
    if (parent === undefined) return undefined
    if (parent.kind === 'server') return { kind: 'child', label: HostParse.programName(row.command), thread: null }
    // A helper starts one program, the CLI it keeps: one `classify` does not know (vibe, copilot) is a harness CLI all the same.
    if (parent.kind === 'helper') return { kind: 'harness', label: HostParse.programName(row.command), thread: parent.thread }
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

/**
 * The agents running here, and every process one runs under: what ending many at once must leave alone. Whether an agent
 * is in a turn or has background work is known only to the server that started it, and to none for a moment after a restart,
 * so each counts as working. A tool an agent started is not an agent.
 */
const agentPids = (options: {
  readonly rows: ReadonlyArray<PsRow>
  readonly owners: ReadonlyMap<number, ProcessOwner>
  readonly harnesses: ReadonlyArray<RecordedHarness>
}): ReadonlySet<number> => {
  const parents = new Map(options.rows.map(row => [row.pid, row.ppid]))
  const recorded = new Set(options.harnesses.map(entry => entry.pid))
  const found = new Set<number>()
  for (const row of options.rows) {
    if (!options.owners.has(row.pid)) continue
    const agent = recorded.has(row.pid) || options.owners.get(row.ppid)?.kind === 'helper' || programWords(row.command).some(word => agentPrograms.has(word))
    if (!agent) continue
    for (let pid: number | undefined = row.pid; pid !== undefined && !found.has(pid); pid = parents.get(pid)) found.add(pid)
  }
  return found
}

/**
 * What notrecode causes, one row per owner, heaviest first. The session helpers share one row: each one's thread already
 * has its CLI's row here and its own row in `threadUsage`.
 */
const ownerUsage = (options: { readonly rows: ReadonlyArray<PsRow>; readonly owners: ReadonlyMap<number, ProcessOwner> }) => {
  const usage = new Map<string, OwnerUsage>()
  for (const row of options.rows) {
    const found = options.owners.get(row.pid)
    if (found === undefined) continue
    const owner = found.kind === 'helper' ? { ...found, thread: null } : found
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
 * the supervisor runs for a thread. Never the server, a supervisor or a session helper (its CLI is what a person ends; the
 * helper then ends itself), and never a worker or another `notre` process: their title says notrecode, not which
 * installation, so ending one could stop somebody else's work.
 */
const endable: ReadonlySet<OwnerKind> = new Set(['supervised', 'harness', 'test', 'child'])

const killable = (owner: ProcessOwner | undefined): boolean => owner !== undefined && endable.has(owner.kind)

export const HostOwners = { attribute: attributeOwners, usage: ownerUsage, threads: threadUsage, agents: agentPids, killable }
