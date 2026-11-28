/* oxlint-disable antislop/no-export-bag, antislop/require-safety-comment-for-type-assertion -- poc/ is evidence, not product code: this spike is throwaway measurement code, and the rules it breaks police product boundaries (typed external payloads, injected services, no argv passthrough) that a proof of concept deliberately does not have yet. */
import { Effect, FileSystem, Option } from 'effect'

/**
 * Process footprint from `/proc`, because the spike's claim is memory per browser and every engine reports it
 * differently (or not at all). Two readers: the whole table with each process's resident set, and the tree under one
 * root pid, which is what "RSS of this browser" means once Chromium's zygote, renderer and GPU processes are counted.
 */
export interface ProcessSample {
  readonly pid: number
  readonly ppid: number
  readonly rssMb: number
  readonly command: string
}

const decoder = new TextDecoder()
const numeric = /^\d+$/u

/** `VmRSS` is the resident set the way `ps -o rss` reads it; a zombie has none, so the line is absent. */
const rssOf = (status: string) => {
  const match = /VmRSS:\s+(\d+)\s+kB/u.exec(status)
  return match === null ? 0 : Number(match[1]) / 1024
}

/** `/proc/<pid>/stat` puts the command in parentheses, and a command may contain spaces or parentheses. */
const parentOf = (stat: string) => {
  const close = stat.lastIndexOf(')')
  if (close < 0) return undefined
  const fields = stat
    .slice(close + 1)
    .trim()
    .split(' ')
  const ppid = Number(fields[1])
  return Number.isFinite(ppid) ? ppid : undefined
}

const commandOf = (cmdline: string) => cmdline.replaceAll('\u0000', ' ').trim().slice(0, 200)

export const processTable = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const entries = yield* fs.readDirectory('/proc').pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<string>)))
  const pids = entries.filter(entry => numeric.test(entry)).map(Number)
  const samples = yield* Effect.forEach(
    pids,
    pid =>
      Effect.gen(function* () {
        const stat = yield* fs.readFileString(`/proc/${pid}/stat`).pipe(Effect.option)
        const status = yield* fs.readFileString(`/proc/${pid}/status`).pipe(Effect.option)
        const cmdline = yield* fs.readFile(`/proc/${pid}/cmdline`).pipe(Effect.option)
        if (Option.isNone(stat) || Option.isNone(status)) return undefined
        const ppid = parentOf(stat.value)
        if (ppid === undefined) return undefined
        return {
          pid,
          ppid,
          rssMb: rssOf(status.value),
          command: Option.isNone(cmdline) ? '' : commandOf(decoder.decode(cmdline.value)),
        } satisfies ProcessSample
      }),
    { concurrency: 16 },
  )
  return samples.filter((sample): sample is ProcessSample => sample !== undefined)
})

/** The root and every process that descends from it, which is one browser instance. */
const treeOf = (table: ReadonlyArray<ProcessSample>, rootPid: number) => {
  const children = new Map<number, ReadonlyArray<number>>()
  for (const sample of table) children.set(sample.ppid, [...(children.get(sample.ppid) ?? []), sample.pid])
  const byPid = new Map(table.map(sample => [sample.pid, sample]))
  const collected: Array<ProcessSample> = []
  const queue = [rootPid]
  while (queue.length > 0) {
    const pid = queue.shift()
    if (pid === undefined) continue
    const sample = byPid.get(pid)
    if (sample !== undefined) collected.push(sample)
    queue.push(...(children.get(pid) ?? []))
  }
  return collected
}

export const treeRssMb = (table: ReadonlyArray<ProcessSample>, rootPid: number) =>
  Math.round(treeOf(table, rootPid).reduce((total, sample) => total + sample.rssMb, 0) * 10) / 10

/** Processes whose command line mentions any of the markers: the way a CLI-spawned browser is counted. */
export const rssOfCommandsMatching = (table: ReadonlyArray<ProcessSample>, markers: ReadonlyArray<string>) => {
  const matched = table.filter(sample => markers.some(marker => sample.command.includes(marker)))
  return { processes: matched.length, rssMb: Math.round(matched.reduce((total, sample) => total + sample.rssMb, 0) * 10) / 10 }
}
