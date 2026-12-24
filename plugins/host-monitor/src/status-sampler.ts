import type { HostShape } from '@notrecode/host'
import { Clock, Duration, Effect, FileSystem, Ref, Semaphore } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { HostStatusReading } from './contracts.ts'
import { HostParse } from './parse.ts'
import { makeProbes } from './probe.ts'

/**
 * The status bar's reading, which never lists the processes: CPU and load come from the kernel's own counters without
 * starting a program, memory from `vm_stat` (`/proc/meminfo` on Linux) and free disk from one `df` a minute. The Host
 * panel's sampler runs `ps` over every process, too much for three numbers that stay on screen all day.
 */

type CpuTimes = Effect.Success<HostShape['cpuTimes']>

/** Free disk moves slowly: one `df` a minute. */
const diskEveryMs = 60_000
/** With no recent baseline, CPU is measured over this long: the counters since boot would show the machine's average day. */
const firstWindow = Duration.millis(250)
const baselineMaxAgeMs = 60_000

const cpuPercentOf = (before: CpuTimes, after: CpuTimes): number | null => {
  const total = after.totalMs - before.totalMs
  return total > 0 ? Math.max(0, Math.min(100, ((after.busyMs - before.busyMs) / total) * 100)) : null
}

export const makeStatusSampler = Effect.fn('host status sampler make')(function* (options: {
  readonly host: Pick<HostShape, 'cpuTimes' | 'hostname' | 'loadAverage' | 'platform' | 'totalMemory'>
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly fs: FileSystem.FileSystem
  readonly diskPath: string
  /** Pages whose ticks fall closer than half of this share one reading. */
  readonly intervalMs: number
}) {
  const { host } = options
  const probes = makeProbes({ spawner: options.spawner, fs: options.fs, platform: host.platform })
  const run = (probe: string, command: string, args: ReadonlyArray<string>) => probes.run(new Set(), probe, command, args).pipe(Effect.option)
  const lock = yield* Semaphore.make(1)
  const baseline = yield* Ref.make<{ readonly at: number; readonly times: CpuTimes } | undefined>(undefined)
  const latest = yield* Ref.make<{ readonly at: number; readonly reading: HostStatusReading } | undefined>(undefined)
  const lastDisk = yield* Ref.make<{ readonly at: number; readonly disk: HostStatusReading['disk'] } | undefined>(undefined)

  const cpu = Effect.gen(function* () {
    const known = yield* Ref.get(baseline)
    const now = yield* Clock.currentTimeMillis
    const recent = known !== undefined && now - known.at <= baselineMaxAgeMs
    const before = recent ? known.times : yield* host.cpuTimes
    if (!recent) yield* Effect.sleep(firstWindow)
    const times = yield* host.cpuTimes
    yield* Ref.set(baseline, { at: yield* Clock.currentTimeMillis, times })

    return { cores: Math.max(1, times.cores), percent: cpuPercentOf(before, times) }
  })

  const memory = Effect.gen(function* () {
    if (host.platform === 'linux') {
      const text = yield* probes.read('memory', '/proc/meminfo').pipe(Effect.option)
      const info = text._tag === 'Some' ? HostParse.meminfo(text.value) : undefined
      return info === undefined ? null : { totalBytes: info.totalBytes, usedBytes: info.totalBytes - info.availableBytes }
    }
    const totalBytes = yield* host.totalMemory
    const text = yield* run('memory', 'vm_stat', [])
    const usedBytes = text._tag === 'Some' ? HostParse.vmStatUsed(text.value) : undefined

    return usedBytes === undefined || totalBytes <= 0 ? null : { totalBytes, usedBytes: Math.min(usedBytes, totalBytes) }
  })

  const disk = Effect.gen(function* () {
    const known = yield* Ref.get(lastDisk)
    const now = yield* Clock.currentTimeMillis
    if (known !== undefined && now - known.at < diskEveryMs) return known.disk
    const text = yield* run('disk', 'df', ['-P', '-k', options.diskPath])
    const volume = text._tag === 'Some' ? HostParse.df(text.value) : undefined
    // A failed read is not kept: the next reading asks again.
    if (volume === undefined) return null
    const found = { path: options.diskPath, ...volume }
    yield* Ref.set(lastDisk, { at: now, disk: found })

    return found
  })

  const take = Effect.gen(function* () {
    const [measured, memoryNow, diskNow, load, name] = yield* Effect.all([cpu, memory, disk, host.loadAverage, host.hostname], { concurrency: 'unbounded' })
    const reading: HostStatusReading = {
      host: { name: name ?? 'this machine', platform: host.platform, cores: measured.cores },
      cpuPercent: measured.percent,
      load: load === undefined ? null : { one: load[0], five: load[1], fifteen: load[2] },
      memory: memoryNow,
      disk: diskNow,
    }
    yield* Ref.set(latest, { at: yield* Clock.currentTimeMillis, reading })

    return reading
  }).pipe(Effect.withSpan('host status sample'))

  /** The current reading, shared by every page that asks within half an interval; one is taken at a time. */
  return lock.withPermits(1)(
    Effect.gen(function* () {
      const known = yield* Ref.get(latest)
      const now = yield* Clock.currentTimeMillis

      return known !== undefined && now - known.at < options.intervalMs / 2 ? known.reading : yield* take
    }),
  )
})
