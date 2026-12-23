import { ParsedCommand } from '@notrecode/host'
import { Clock, Duration, Effect, FileSystem, Ref, Semaphore, Stream } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { HostOwners, type ProcessOwner, type RecordedHarness, type SupervisedProcess } from './attribute.ts'
import type { HostMetrics, HostProcess, HostSample } from './contracts.ts'
import { HostParse, type PsRow, type Traffic } from './parse.ts'

/**
 * Reads the machine once per interval, whoever asks: the dashboard's two operations share one reading, and the history
 * grows only while somebody reads (no background sampling, so an installation nobody watches pays nothing). A process's
 * CPU is the CPU time it used since the previous reading over the time that passed, as htop computes it; the first
 * reading falls back to what `ps` reports.
 */

/** A probe that did not answer, or answered something this build cannot read, in the user's words and with what would make it answer. */
interface ProbeFailure {
  readonly probe: string
  readonly reason: string
  readonly hint: string
}

const probeOutputLimit = 4 * 1024 * 1024
const probeTimeout = Duration.seconds(5)

/** One process table: the rows with their CPU over the last reading, and who owns each. */
export interface ProcessReading {
  readonly at: number
  readonly rows: ReadonlyArray<PsRow>
  readonly owners: ReadonlyMap<number, ProcessOwner>
  /** Why the table is empty when it could not be read: unknown processes, never "no process". */
  readonly unread: ProbeFailure | undefined
}

/** One full reading: the process table, the machine's counters, and the history the dashboard draws. */
export interface Reading extends ProcessReading {
  readonly metrics: HostMetrics
}

interface ProcessTable {
  readonly rows: ReadonlyArray<PsRow>
  readonly unread: ProbeFailure | undefined
}

interface Previous {
  readonly at: number
  readonly cpuTimes: ReadonlyMap<number, number>
  readonly procStat: { readonly busy: number; readonly total: number } | undefined
  readonly traffic: Traffic | undefined
}

/** `R` is what reading the supervised processes and harnesses needs: the kernel in a server, nothing on a fleet worker. */
export interface SamplerOptions<R> {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly fs: FileSystem.FileSystem
  readonly platform: string
  readonly selfPid: number
  /** The volume whose space the Disk tile shows: the installation home's. */
  readonly diskPath: string
  /** Two reads closer than this share one reading. */
  readonly intervalMs: number
  /** Points of history kept. */
  readonly historySize: number
  /** The processes the supervisor runs, with the thread that started each; empty when the processes plugin is off. */
  readonly supervised: Effect.Effect<ReadonlyArray<SupervisedProcess>, never, R>
  /** The harness CLIs the agent runtimes run, with their threads; empty when no runtime is loaded. */
  readonly harnesses: Effect.Effect<ReadonlyArray<RecordedHarness>, never, R>
}

const psArgs = ['-Aww', '-o', 'pid=,ppid=,pcpu=,rss=,time=,stat=,args=']

const platformHint = (platform: string, program: string) =>
  platform === 'linux'
    ? `Check that \`${program}\` answers in a shell on this machine and that /proc is mounted; until then this reading stays empty.`
    : `Check that \`${program}\` answers in a shell on this machine (it ships with macOS); until then this reading stays empty.`

/** An answer that parses to nothing is a probe that failed: a counter read as 0 says the machine is idle when nobody knows. */
const unreadable = (probe: string, program: string): ProbeFailure => ({
  probe,
  reason: `${program} answered in a form this version cannot read`,
  hint: `Update NOTREcode on this machine; if it stays, report it with what \`${program}\` prints there.`,
})

export const makeSampler = Effect.fn('host sampler make')(function* <R>(options: SamplerOptions<R>) {
  const run = (started: Set<number>, probe: string, command: string, args: ReadonlyArray<string>): Effect.Effect<string, ProbeFailure> =>
    Effect.gen(function* () {
      const hint = platformHint(options.platform, command)
      const handle = yield* options.spawner
        .spawn(ParsedCommand.make(command, args, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', forceKillAfter: '1 second' }))
        .pipe(Effect.mapError(() => ({ probe, reason: `${command} could not be started`, hint })))
      started.add(Number(handle.pid))
      const collected = yield* Effect.all(
        [
          handle.stdout.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => '',
              (text, chunk) => (text.length >= probeOutputLimit ? text : text + chunk),
            ),
          ),
          handle.exitCode,
        ],
        { concurrency: 'unbounded' },
      ).pipe(
        Effect.mapError(() => ({ probe, reason: `${command} could not be read`, hint })),
        Effect.timeoutOption(probeTimeout),
      )
      if (collected._tag === 'None') return yield* Effect.fail({ probe, reason: `${command} did not answer in ${Duration.format(probeTimeout)}`, hint })
      const [stdout, exitCode] = collected.value
      if (Number(exitCode) !== 0) return yield* Effect.fail({ probe, reason: `${command} exited ${Number(exitCode)}`, hint })

      return stdout
    }).pipe(Effect.scoped)

  const read = (probe: string, path: string): Effect.Effect<string, ProbeFailure> =>
    options.fs.readFileString(path).pipe(Effect.mapError(() => ({ probe, reason: `${path} could not be read`, hint: platformHint(options.platform, path) })))

  /** A probe's text, or nothing and one line in `unavailable`. */
  const attempt = (failures: Array<ProbeFailure>, effect: Effect.Effect<string, ProbeFailure>) =>
    effect.pipe(
      Effect.map((text): string | undefined => text),
      Effect.catch(failure => Effect.sync(() => (failures.push(failure), undefined))),
    )

  /** The process table, or why there is none. This process is always in it, so a table with no row was not read. */
  const table = (probes: Set<number>) =>
    run(probes, 'processes', 'ps', psArgs).pipe(
      Effect.map(HostParse.ps),
      Effect.filterOrFail(
        rows => rows.length > 0,
        () => unreadable('processes', 'ps'),
      ),
      Effect.match({
        onSuccess: (rows): ProcessTable => ({ rows, unread: undefined }),
        onFailure: (unread): ProcessTable => ({ rows: [], unread }),
      }),
    )

  const previous = yield* Ref.make<Previous | undefined>(undefined)
  const history = yield* Ref.make<ReadonlyArray<HostSample>>([])
  const latest = yield* Ref.make<Reading | undefined>(undefined)
  const lock = yield* Semaphore.make(1)

  /**
   * One `ps` and one attribution: what every process-shaped operation reads. The full reading below adds the machine's
   * counters; `host.limits` and `host.endSurplus` answer from this alone, so a spawn-limit read costs one probe instead
   * of the five a full sample spends (and never the process table's bytes twice).
   */
  const processesOf = (input: { readonly table: ProcessTable; readonly probes: ReadonlySet<number> }) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      const before = yield* Ref.get(previous)
      const elapsedMs = before === undefined ? 0 : at - before.at
      // CPU over the last interval: htop's delta when the previous reading is recent, else what ps says.
      const parsed = input.table.rows
      const rows = parsed.map(row => {
        const earlier = before?.cpuTimes.get(row.pid)
        if (earlier === undefined || elapsedMs < 200 || elapsedMs > 60_000) return row
        const cpuPercent = Math.max(0, ((row.cpuTimeMs - earlier) / elapsedMs) * 100)
        return { pid: row.pid, ppid: row.ppid, cpuPercent, memoryBytes: row.memoryBytes, cpuTimeMs: row.cpuTimeMs, command: row.command }
      })
      const supervised = yield* options.supervised
      const harnesses = yield* options.harnesses
      const owners = HostOwners.attribute({ rows, selfPid: options.selfPid, supervised, probes: input.probes, harnesses })

      return { at, before, elapsedMs, rows, owners, unread: input.table.unread, cpuTimes: new Map(parsed.map(row => [row.pid, row.cpuTimeMs])) }
    })

  const take = Effect.gen(function* () {
    const failures: Array<ProbeFailure> = []
    // The probes this reading runs, so the server's own sampling counts as the server in the reading it takes.
    const probes = new Set<number>()
    const linux = options.platform === 'linux'
    const [processTable, dfText, machineText, memoryText, loadText, netText, nameText] = yield* Effect.all(
      [
        table(probes),
        attempt(failures, run(probes, 'disk', 'df', ['-P', '-k', options.diskPath])),
        attempt(failures, linux ? read('cpu', '/proc/stat') : run(probes, 'cpu', 'sysctl', ['-n', 'hw.ncpu', 'hw.memsize', 'kern.hostname', 'vm.loadavg'])),
        attempt(failures, linux ? read('memory', '/proc/meminfo') : run(probes, 'memory', 'vm_stat', [])),
        linux ? attempt(failures, read('load', '/proc/loadavg')) : Effect.succeed(undefined),
        attempt(failures, linux ? read('network', '/proc/net/dev') : run(probes, 'network', 'netstat', ['-ibn'])),
        linux ? attempt(failures, read('name', '/proc/sys/kernel/hostname')) : Effect.succeed(undefined),
      ],
      { concurrency: 'unbounded' },
    )
    const process = yield* processesOf({ table: processTable, probes })
    const { at, before, elapsedMs, rows, owners, unread } = process
    if (unread !== undefined) failures.push(unread)
    /** What a probe's text says; a text that says nothing this build reads is one more line in `unavailable`. */
    const parsed = <A>(probe: string, program: string, text: string | undefined, parse: (text: string) => A | undefined): A | undefined => {
      if (text === undefined) return undefined
      const value = parse(text)
      if (value === undefined) failures.push(unreadable(probe, program))
      return value
    }

    const darwinLines = linux ? [] : (machineText ?? '').split('\n')
    const cores = parsed('cpu', linux ? '/proc/stat' : 'sysctl hw.ncpu', machineText, text => {
      const count = linux ? text.split('\n').filter(line => /^cpu\d+\s/u.test(line)).length : Number(darwinLines[0])
      return Number.isInteger(count) && count > 0 ? count : undefined
    })
    const coreCount = cores ?? 1
    const procStat = linux ? HostParse.procStat(machineText ?? '') : undefined
    const cpuPercent = linux
      ? procStat === undefined
        ? null
        : (() => {
            const base = before?.procStat
            const busy = base === undefined ? procStat.busy : procStat.busy - base.busy
            const total = base === undefined ? procStat.total : procStat.total - base.total
            return total > 0 ? Math.min(100, (busy / total) * 100) : null
          })()
      : unread !== undefined || cores === undefined
        ? null
        : Math.min(100, rows.reduce((sum, row) => sum + row.cpuPercent, 0) / coreCount)

    const memory = linux
      ? (() => {
          const info = parsed('memory', '/proc/meminfo', memoryText, HostParse.meminfo)
          return info === undefined ? null : { totalBytes: info.totalBytes, usedBytes: info.totalBytes - info.availableBytes }
        })()
      : (() => {
          const totalBytes = parsed('memory', 'sysctl hw.memsize', machineText, () => {
            const bytes = Number(darwinLines[1])
            return bytes > 0 ? bytes : undefined
          })
          const usedBytes = parsed('memory', 'vm_stat', memoryText, HostParse.vmStatUsed)
          return totalBytes !== undefined && usedBytes !== undefined ? { totalBytes, usedBytes: Math.min(usedBytes, totalBytes) } : null
        })()
    const averages = linux
      ? parsed('load', '/proc/loadavg', loadText, HostParse.loadavg)
      : parsed('load', 'sysctl vm.loadavg', machineText, () => HostParse.loadavg(darwinLines[3] ?? ''))
    const load = averages === undefined ? null : { one: averages[0], five: averages[1], fifteen: averages[2] }
    const traffic = linux ? parsed('network', '/proc/net/dev', netText, HostParse.netDev) : parsed('network', 'netstat', netText, HostParse.netstat)
    const network =
      traffic === undefined || before?.traffic === undefined || elapsedMs <= 0
        ? null
        : {
            receivedPerSecond: Math.max(0, ((traffic.receivedBytes - before.traffic.receivedBytes) / elapsedMs) * 1000),
            sentPerSecond: Math.max(0, ((traffic.sentBytes - before.traffic.sentBytes) / elapsedMs) * 1000),
          }
    const volume = parsed('disk', 'df', dfText, HostParse.df)

    const notrecode = HostOwners.usage({ rows, owners })

    const sample: HostSample = {
      at,
      cpuPercent,
      memoryUsedBytes: memory?.usedBytes ?? null,
      load1: load?.one ?? null,
      receivedPerSecond: network?.receivedPerSecond ?? null,
      sentPerSecond: network?.sentPerSecond ?? null,
      // Per core, like the CPU tile: the same scale draws both lines.
      notrecodeCpuPercent:
        unread !== undefined || cores === undefined ? null : Math.min(100, notrecode.reduce((sum, entry) => sum + entry.cpuPercent, 0) / coreCount),
      notrecodeMemoryBytes: unread === undefined ? notrecode.reduce((sum, entry) => sum + entry.memoryBytes, 0) : null,
    }
    const points = yield* Ref.updateAndGet(history, points => [...points, sample].slice(-options.historySize))
    yield* Ref.set(previous, { at, cpuTimes: process.cpuTimes, procStat, traffic })

    const reading: Reading = {
      at,
      rows,
      owners,
      unread,
      metrics: {
        host: { name: (linux ? nameText : darwinLines[2])?.trim() || 'this machine', platform: options.platform, cores: coreCount },
        at,
        cpuPercent,
        load,
        memory,
        disk: volume === undefined ? null : { path: options.diskPath, ...volume },
        network,
        history: points,
        notrecode,
        threads: HostOwners.threads({ rows, owners }).map(usage => ({ ...usage, title: null })),
        unavailable: failures,
      },
    }
    yield* Ref.set(latest, reading)

    return reading
  }).pipe(Effect.withSpan('host sample'))

  /** The current reading: the cached one while it is younger than the interval, else a new one (one at a time). */
  const current = lock.withPermits(1)(
    Effect.gen(function* () {
      const cached = yield* Ref.get(latest)
      const now = yield* Clock.currentTimeMillis
      if (cached !== undefined && now - cached.at < options.intervalMs) return cached
      return yield* take
    }),
  )

  /** A fresh reading regardless of the interval: what a kill checks ownership against. */
  const fresh = lock.withPermits(1)(take)

  /** The process table alone, always fresh: the reads that answer about processes and nothing else (`host.limits`). */
  const processes = lock.withPermits(1)(
    Effect.gen(function* () {
      const probes = new Set<number>()
      const read = yield* processesOf({ table: yield* table(probes), probes })

      return { at: read.at, rows: read.rows, owners: read.owners, unread: read.unread } satisfies ProcessReading
    }),
  )

  return { current, fresh, processes }
})

const commandLimit = 300

/** The process rows a reading holds, as `host.processes` answers them. */
export const processRows = (reading: ProcessReading): ReadonlyArray<HostProcess> =>
  reading.rows.map(row => {
    const owner = reading.owners.get(row.pid)
    return {
      pid: row.pid,
      ppid: row.ppid,
      name: HostParse.programName(row.command),
      command: row.command.length > commandLimit ? `${row.command.slice(0, commandLimit - 1)}…` : row.command,
      cpuPercent: row.cpuPercent,
      memoryBytes: row.memoryBytes,
      cpuTimeMs: row.cpuTimeMs,
      owner: owner ?? null,
      killable: HostOwners.killable(owner),
    }
  })
