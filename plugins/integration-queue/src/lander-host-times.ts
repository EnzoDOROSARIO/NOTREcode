import { Option, Schema } from 'effect'
import { LanderBudget } from './lander-budget.ts'
import { LanderTestLog } from './lander-test-log.ts'

/**
 * What a unit test file costs on this very host (^t6wq4hzn). The shared record holds another host's times, two to three
 * times too high for a faster one, and one slow run there shut a file out for good. Each gate keeps the times of its green
 * files, and the next one prices a file by the median of its last five runs here. Only three runs or more can put a file
 * over the per-file cap; a file with fewer costs the lower of them, one with none the shared record's time, both at most
 * the cap. A run counts while the test file is unchanged; the gate drops runs older than seven days.
 */

/** The runs a price looks at, and how many of them it takes before a file can be left out for being slow. */
const countedRuns = 5
const provenRuns = 3

/** `git ls-files -s` as path → blob: the content a run belongs to. */
const blobsOf = (listing: string): ReadonlyMap<string, string> =>
  new Map(
    listing.split('\n').flatMap(line => {
      const [head = '', file] = line.split('\t')
      const blob = head.split(' ')[1]

      return file === undefined || blob === undefined ? [] : [[file, blob] as const]
    }),
  )

/** The shard hosts file's rows that run on the gate's own host (`<name> local …`). */
const localHosts = (hosts: string): ReadonlySet<string> =>
  new Set(
    hosts.split('\n').flatMap(line => {
      const [name = '', target] = line.trim().split(/\s+/u)

      return target === 'local' && !name.startsWith('#') ? [name] : []
    }),
  )

const shardHeader = /^=== (shard|retry) (\S+)/u

/** The log without what other hosts ran: a shard's part opens with `=== shard <host>`, a part another host took over with `=== retry`. */
const ownLines = (input: { readonly log: string; readonly local: ReadonlySet<string> }) => {
  let own = true

  return input.log
    .split('\n')
    .filter(line => {
      const header = shardHeader.exec(line)
      if (header !== null) own = header[1] === 'shard' && input.local.has(header[2] ?? '')

      return own
    })
    .join('\n')
}

/** The rows a gate keeps, `<file>\t<milliseconds>\t<blob>`: the green files that ran here. A cached result prints no time, so it leaves none. */
const rows = (input: { readonly logs: ReadonlyArray<string>; readonly hosts: string; readonly listing: string }) => {
  const blobs = blobsOf(input.listing)
  const local = localHosts(input.hosts)
  const times = new Map(input.logs.flatMap(log => LanderTestLog.fileTimes(ownLines({ log, local }))).map(file => [file.id, file] as const))

  return [...times.values()]
    .flatMap(({ id, green, ms }) => {
      const blob = blobs.get(id)

      return green && ms !== undefined && blob !== undefined ? [`${id}\t${ms}\t${blob}`] : []
    })
    .toSorted()
}

const medianOf = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)

  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** This host's runs of each file as it is now, newest first, at most `countedRuns`. */
const runsOf = (input: { readonly gates: ReadonlyArray<string>; readonly listing: string }) => {
  const blobs = blobsOf(input.listing)
  const runs = new Map<string, Array<number>>()
  for (const line of input.gates.flatMap(gate => gate.split('\n'))) {
    const [file = '', ms = '', blob] = line.split('\t')
    if (blob === undefined || blobs.get(file) !== blob || !/^\d+$/u.test(ms)) continue
    const kept = runs.get(file) ?? []
    if (kept.length < countedRuns) runs.set(file, [...kept, Number(ms)])
  }

  return runs
}

const Priced = Schema.fromJsonString(
  Schema.Struct({
    projects: Schema.Struct({ unit: Schema.Struct({ files: Schema.Record(Schema.String, Schema.Struct({ duration: Schema.Number })) }) }),
  }),
)

/** Every file's price in the test map's `results.json` shape, and the files this host has proven too slow for a gate. `gates` is newest first. */
const price = (input: { readonly shared: string; readonly gates: ReadonlyArray<string>; readonly listing: string; readonly maxSeconds: number }) => {
  const cap = input.maxSeconds * 1000
  const runs = runsOf(input)
  const files = new Map([...LanderBudget.durationsOf(input.shared)].map(([file, ms]) => [file, Math.min(ms, cap)] as const))
  for (const [file, times] of runs) files.set(file, times.length < provenRuns ? Math.min(...times, cap) : medianOf(times))
  const slow = [...runs].filter(([file, times]) => times.length >= provenRuns && (files.get(file) ?? 0) > cap)

  return {
    results: Schema.encodeOption(Priced)({
      projects: { unit: { files: Object.fromEntries([...files].map(([file, duration]) => [file, { duration }])) } },
    }).pipe(Option.getOrElse(() => '')),
    slow: slow.map(([file, times]) => `${file} ${Math.round((files.get(file) ?? 0) / 1000)} ${times.length}`).toSorted(),
  }
}

export const LanderHostTimes = { rows, price }
