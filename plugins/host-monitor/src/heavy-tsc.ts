import { ParsedCommand } from '@notrecode/host'
import type { ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, Stream } from 'effect'
import type { KernelHandleShape } from '@notrecode/kernel/kernel-service'
import { repeatWhileCurrent } from '@notrecode/kernel/repeat-while-current'
import type { ProgramRow } from './busiest-programs.ts'
import { HostParse } from './parse.ts'

/**
 * Names whoever starts a `tsc` that grows past a few gigabytes: a whole-repository check on this machine reaches 18 GB
 * and more before somebody kills it, and by then its parents are gone. Reads only `comm` (the executable), never
 * arguments, so a secret on a command line never reaches the log.
 */
interface CommRow extends ProgramRow {
  readonly ppid: number
  readonly rssKib: number
  readonly comm: string
}

interface ChainLink {
  readonly pid: number
  readonly comm: string
}

interface HeavyTscEntry {
  readonly pid: number
  readonly rssKib: number
  readonly comm: string
  /** Parent first, up to the first process with no known parent. */
  readonly parents: ReadonlyArray<ChainLink>
}

const maxParents = 16

/**
 * A program can write its own title over `comm`, with arguments in it. macOS keeps the name of the executable beside it
 * (`ucomm`, always 16 columns); Linux does not, so only the first word is taken for a name there.
 */
const formats = {
  darwin: { columns: 'pid=,ppid=,rss=,time=,ucomm=,comm=', line: /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+) (.{16}) (\S.*?)\s*$/u },
  other: { columns: 'pid=,ppid=,rss=,time=,comm=', line: /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(?=([^\s/]+))(\S.*?)\s*$/u },
}
const formatFor = (platform: string) => (platform === 'darwin' ? formats.darwin : formats.other)

const parseCommRows = (text: string, platform: string): ReadonlyArray<CommRow> =>
  text.split('\n').flatMap(line => {
    const match = formatFor(platform).line.exec(line)
    if (match === null) return []
    const [, pid, ppid, rss, time = '', name = '', comm = ''] = match

    return [{ pid: Number(pid), ppid: Number(ppid), rssKib: Number(rss), cpuTimeMs: HostParse.cpuTime(time) ?? 0, name: name.trim(), comm }]
  })

const isTsc = (comm: string) => /(?:^|\/)tsc$/u.test(comm)

const heavyTscChains = (input: { readonly rows: ReadonlyArray<CommRow>; readonly thresholdKib: number }): ReadonlyArray<HeavyTscEntry> => {
  const byPid = new Map(input.rows.map(row => [row.pid, row]))
  const parentsOf = (row: CommRow): ReadonlyArray<ChainLink> => {
    const parents: Array<ChainLink> = []
    let parent = byPid.get(row.ppid)
    while (parent !== undefined && parents.length < maxParents && parent.pid !== row.pid) {
      parents.push({ pid: parent.pid, comm: parent.comm })
      parent = parent.ppid === parent.pid ? undefined : byPid.get(parent.ppid)
    }
    return parents
  }
  return input.rows
    .filter(row => isTsc(row.comm) && row.rssKib > input.thresholdKib)
    .map(row => ({ pid: row.pid, rssKib: row.rssKib, comm: row.comm, parents: parentsOf(row) }))
}

export const HeavyTsc = { parseCommRows, heavyTscChains }

const readComms = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service'], platform: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ParsedCommand.make('ps', ['-A', '-o', formatFor(platform).columns], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', forceKillAfter: '1 second' }),
      )
      return yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString)
    }),
  )

/** Logs each heavy `tsc` once, with its parent chain, and hands every reading on; sleeps first, so a boot never runs `ps`. */
export const watchHeavyTsc = Effect.fn('host heavy tsc watch')(function* (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly every: Duration.Input
  readonly thresholdKib: number
  readonly platform: string
  /** Told of every reading, so that nobody else runs `ps` for the same processes. */
  readonly onRows: (rows: ReadonlyArray<ProgramRow>) => Effect.Effect<void>
  readonly handle: Pick<KernelHandleShape, 'retired'>
}) {
  const logged = new Set<number>()
  const pass = Effect.gen(function* () {
    const rows = parseCommRows(yield* readComms(input.spawner, input.platform), input.platform)
    yield* input.onRows(rows)
    const heavy = heavyTscChains({ rows, thresholdKib: input.thresholdKib })
    const current = new Set(heavy.map(entry => entry.pid))
    for (const pid of logged) if (!current.has(pid)) logged.delete(pid)
    const fresh = heavy.filter(entry => !logged.has(entry.pid))
    for (const entry of fresh) logged.add(entry.pid)
    yield* Effect.forEach(fresh, entry =>
      Effect.logWarning('tsc over the memory threshold').pipe(
        Effect.annotateLogs({
          pid: entry.pid,
          rssMiB: Math.round(entry.rssKib / 1024),
          comm: entry.comm,
          parents: entry.parents.map(link => `${link.pid}:${link.comm}`).join(' <- '),
        }),
      ),
    )
  }).pipe(Effect.ignore, Effect.withSpan('host heavy tsc pass'))
  return yield* pass.pipe(repeatWhileCurrent(input.handle, input.every, { waitFirst: true }))
})
