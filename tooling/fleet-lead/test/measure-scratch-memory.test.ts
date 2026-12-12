import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { expect } from 'vitest'
import { sample } from '../measure-scratch-memory.ts'

/**
 * One bounded `/proc` tree written into a temporary directory, so the production `sample` runs its real listing, real
 * ownership filter and real reads without a process being spawned, signalled or killed: the fixture is files, and the
 * only process identity in it is a pair of numbers this file wrote.
 *
 * The tree carries what a real one does — `self/status` naming the uid, one directory per pid, `stat`, `status` and
 * `smaps_rollup` under each — plus the three shapes the listing has to survive: a process the harness does not own, a
 * pid that vanished between the listing and the read (its `stat` is there, the rest is gone), and a pid whose
 * `smaps_rollup` the kernel withheld while `status` still answers.
 */

/** `/proc/<pid>/stat`: `comm` in parentheses, then field 3 up to the start time at field 22 (index 19 of the rest). */
const statRow = (row: { pid: number; ppid: number; startTime: number; name: string }) =>
  `${row.pid} (${row.name}) S ${row.ppid} ${row.pid} ${row.pid} 0 -1 4194560 1000 0 0 0 5 3 0 0 20 0 12 0 ${row.startTime} 123456789 1024 18446744073709551615\n`

/** `/proc/<pid>/status`: `VmRSS` absent means the file answered without a resident number, which is unknown, not zero. */
const statusFile = (row: { pid: number; ppid: number; name: string; rssKb?: number }) =>
  [
    `Name:\t${row.name}`,
    'Umask:\t0022',
    `Tgid:\t${row.pid}`,
    `Pid:\t${row.pid}`,
    `PPid:\t${row.ppid}`,
    ...(row.rssKb === undefined ? [] : [`VmRSS:\t   ${row.rssKb} kB`]),
    'Threads:\t7',
  ].join('\n')

/** `/proc/<pid>/smaps_rollup`: the two rolled-up numbers the report keeps apart. */
const rollupFile = (row: { rssKb: number; pssKb: number }) =>
  [`Rss:              ${row.rssKb} kB`, `Pss:              ${row.pssKb} kB`, 'Swap:             0 kB'].join('\n')

/** The root the harness recorded, its three descendants, and a process with an identical name that it does not own. */
const daemon = { pid: 4100, ppid: 1, startTime: 918_273, name: 'notre serve' }
const child = { pid: 4101, ppid: 4100, startTime: 918_300, name: 'node' }
const vanished = { pid: 4102, ppid: 4100, startTime: 918_310, name: 'sh' }
const withheld = { pid: 4103, ppid: 4100, startTime: 918_320, name: 'esbuild' }
const outsider = { pid: 4200, ppid: 1, startTime: 900_000, name: 'notre serve' }

/**
 * The requirement, asserted where it is real: `sample` takes a value, so the filesystem it reads through must be in its
 * effect's context. This is `true` and `node --run typecheck` passes only while that holds.
 */
const declaresFileSystem: FileSystem.FileSystem extends Effect.Services<ReturnType<typeof sample>> ? true : false = true

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const procRoot = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-proc-fixture-' })
  const write = (relative: string, text: string) => fs.writeFileString(path.join(procRoot, relative), text)
  const pidDirectory = (pid: number) => fs.makeDirectory(path.join(procRoot, String(pid)), { recursive: true })
  // The ownership filter compares against the uid `self/status` names, so the fixture names the uid that really owns
  // the directories it just made: no fixture process, and no assumption about which user runs the suite.
  const uid = Option.getOrThrow((yield* fs.stat(procRoot)).uid)
  yield* fs.makeDirectory(path.join(procRoot, 'self'), { recursive: true })
  yield* fs.makeDirectory(path.join(procRoot, 'sys/kernel'), { recursive: true })
  yield* write('self/status', `Name:\tself\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nGid:\t${uid}\n`)
  yield* write('sys/kernel/hostname', 'proc-fixture\n')

  // The daemon and its child: both fully readable, so their two numbers are summed.
  yield* pidDirectory(daemon.pid)
  yield* write(`${daemon.pid}/stat`, statRow(daemon))
  yield* write(`${daemon.pid}/status`, statusFile(daemon))
  yield* write(`${daemon.pid}/smaps_rollup`, rollupFile({ rssKb: 120_000, pssKb: 80_000 }))
  yield* pidDirectory(child.pid)
  yield* write(`${child.pid}/stat`, statRow(child))
  yield* write(`${child.pid}/status`, statusFile(child))
  yield* write(`${child.pid}/smaps_rollup`, rollupFile({ rssKb: 60_000, pssKb: 30_000 }))

  // A pid that vanished mid-sample: its stat row was listed, `status` and `smaps_rollup` are gone.
  yield* pidDirectory(vanished.pid)
  yield* write(`${vanished.pid}/stat`, statRow(vanished))

  // A pid whose smaps_rollup is withheld but whose status still answers: RSS falls back, PSS stays unknown.
  yield* pidDirectory(withheld.pid)
  yield* write(`${withheld.pid}/stat`, statRow(withheld))
  yield* write(`${withheld.pid}/status`, statusFile({ ...withheld, rssKb: 48_000 }))

  // An unrelated process with the same display name and larger numbers: the uid matches, the lineage does not.
  yield* pidDirectory(outsider.pid)
  yield* write(`${outsider.pid}/stat`, statRow(outsider))
  yield* write(`${outsider.pid}/status`, statusFile({ ...outsider, rssKb: 900_000 }))
  yield* write(`${outsider.pid}/smaps_rollup`, rollupFile({ rssKb: 900_000, pssKb: 700_000 }))

  return { procRoot }
})

describe('one sample over a bounded proc tree', () => {
  it.effect('attributes only the processes it owns, and keeps a vanished status file out of the sums', () =>
    Effect.gen(function* () {
      const { procRoot } = yield* fixture
      const result = yield* sample({ root: { pid: daemon.pid, startTime: daemon.startTime }, procRoot })
      // The daemon, its child, the pid whose status vanished and the pid whose rollup was withheld: four processes,
      // and never the outsider that shares the daemon's name.
      expect(result.pids).toStrictEqual([4100, 4101, 4102, 4103])
      expect(result.totals.processes).toBe(4)
      // 120000 + 60000 + 0 + 48000 kB: the vanished pid contributes nothing, and the outsider's 900000 not at all.
      expect(result.totals.rssBytes).toBe((120_000 + 60_000 + 48_000) * 1024)
      // 80000 + 30000 kB: the withheld rollups are unknown, never zero, so neither pid adds a resident-and-PSS number.
      expect(result.totals.pssBytes).toBe((80_000 + 30_000) * 1024)
      expect(result.totals.rssUnknown).toStrictEqual([4102])
      expect(result.totals.pssUnknown).toStrictEqual([4102, 4103])
      expect(result.totals.complete).toBe(false)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reads a missing status file as unknown instead of failing the sample', () =>
    Effect.gen(function* () {
      const { procRoot } = yield* fixture
      const result = yield* sample({ root: { pid: daemon.pid, startTime: daemon.startTime }, procRoot })
      const gone = result.memories.find(memory => memory.stat.pid === vanished.pid)
      // The stat row was listed, so the process is reported; both of its readings are unknown, which the report names.
      expect(gone?.rssBytes).toBeNull()
      expect(gone?.pssBytes).toBeNull()
      const fallback = result.memories.find(memory => memory.stat.pid === withheld.pid)
      // `status` still answered, so resident comes from `VmRSS` while PSS stays unknown rather than becoming zero.
      expect(fallback?.rssBytes).toBe(48_000 * 1024)
      expect(fallback?.pssBytes).toBeNull()
      // The outsider is fully readable and still absent: a name is not an identity.
      expect(result.memories.map(memory => memory.stat.pid)).not.toContain(outsider.pid)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reports nothing for a root identity that is already gone', () =>
    Effect.gen(function* () {
      const { procRoot } = yield* fixture
      const result = yield* sample({ root: { pid: daemon.pid, startTime: 500_000 }, procRoot })
      expect(result.pids).toStrictEqual([])
      expect(result.totals.processes).toBe(0)
      expect(result.totals.rssBytes).toBe(0)
      expect(result.totals.complete).toBe(true)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('names the filesystem its effect needs, and takes no filesystem argument', () => {
    // The requirement is a type fact before a runtime one: `declaresFileSystem` is `true` only while the effect's
    // context holds `FileSystem.FileSystem`, and `node --run typecheck` turns red the moment a caller starts passing a
    // handle again. The arity is the runtime half: one value in, `{ root, procRoot }`.
    expect(declaresFileSystem).toBe(true)
    expect(sample.length).toBe(1)
  })
})
