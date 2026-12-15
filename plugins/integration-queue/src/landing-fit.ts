import { Array, Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * What a gate costs (integration-queue R2, the batch budget): the queue prices a line's gate from the records it has, so
 * a batch stops at `LANDQ_BATCH_SECONDS` of predicted time instead of at a count. A line the records name costs its own
 * last `gateSeconds`; a fresh one costs `intercept + slope · changedFiles`, fitted over every record whose commit still
 * has a changed count (`landq.sh fit`), and past the range that fit saw a fresh line costs its own size (`120 s + 2 s per
 * changed file`: the selector reaches roughly two test files per changed file through importers).
 */

/** One record of `gates.jsonl`, the fields the fit reads. */
export interface GateRecord {
  readonly at: string
  readonly lines: ReadonlyArray<string>
  readonly sha: string
  readonly gateSeconds: number
}

/** `gateSeconds ≈ intercept + slope · changedFiles`, with the error it made on the records it saw. */
export interface GateFit {
  readonly intercept: number
  readonly slope: number
  /** Records that had both a gate time and a changed count. */
  readonly samples: number
  /** Mean absolute error, in seconds. */
  readonly error: number
  /** The largest changed count the fit saw: past it the fit says nothing, so the line is priced by its size. */
  readonly maxChanged: number
}

/** Every fit the queue knows: all records, then each lander that gated some of them. */
export interface GateFitBook {
  /** Epoch seconds of the newest record the book was fitted on. */
  readonly at: number
  readonly all: GateFit
  readonly hosts: ReadonlyMap<string, GateFit>
}

/** One line of the ledger as the host join reads it: when, which branch, which lander ran it. */
export interface GateHostRow {
  readonly at: string
  readonly branch: string
  readonly host: string
}

const GateRecordRow = Schema.Struct({
  at: Schema.optional(Schema.String),
  lines: Schema.optional(Schema.Array(Schema.String)),
  sha: Schema.optional(Schema.String),
  gateSeconds: Schema.optional(Schema.Number),
})
const GateFitShape = Schema.Struct({
  intercept: Schema.Number,
  slope: Schema.Number,
  samples: Schema.Number,
  error: Schema.Number,
  maxChanged: Schema.Number,
})
const GateFitBookShape = Schema.Struct({
  at: Schema.optional(Schema.Number),
  all: Schema.optional(GateFitShape),
  hosts: Schema.optional(Schema.Record(Schema.String, GateFitShape)),
})

const decodeGateRecord = Schema.decodeUnknownOption(Schema.fromJsonString(GateRecordRow))
const decodeBook = Schema.decodeUnknownOption(Schema.fromJsonString(GateFitBookShape))

const empty = (): GateFit => ({ intercept: 0, slope: 0, samples: 0, error: 0, maxChanged: 0 })

export class GateFitRules {
  /** A fit with no records: the composer then prices every line by its size. */
  static nothing() {
    return empty()
  }

  /** The usable records of `gates.jsonl`: a sha, a gate time and at least one line. */
  static records(text: string) {
    return Array.flatMap(
      text.split('\n').filter(line => line.trim() !== ''),
      (line): ReadonlyArray<GateRecord> => {
        const decoded = decodeGateRecord(line)
        if (Option.isNone(decoded)) return []
        const record = decoded.value
        if (record.sha === undefined || record.sha === '' || record.gateSeconds === undefined || record.gateSeconds <= 0) return []
        const lines = record.lines ?? []

        return lines.length === 0 ? [] : [{ at: record.at ?? '', lines, sha: record.sha, gateSeconds: record.gateSeconds }]
      },
    )
  }

  /** The ledger's host rows: the `batch of N on <host>` decision each running entry recorded. */
  static hosts(text: string) {
    return Array.flatMap(
      text.split('\n').filter(line => line !== ''),
      (line): ReadonlyArray<GateHostRow> => {
        const [, at = '', branch = '', , detail = ''] = line.split('\t')
        // `batch of 1 on host-a (lane 1) mode=...`, never `re-gating on new main (lane 1...)`.
        const host = / on ([a-zA-Z0-9._-]+) \(lane/u.exec(detail)?.[1]

        return at === '' || branch === '' || host === undefined ? [] : [{ at, branch, host }]
      },
    )
  }

  /** The lander that ran a record: its first line's last host decision at or before the record. */
  static hostOf(rows: ReadonlyArray<GateHostRow>, record: GateRecord) {
    let found = ''
    let at = ''
    for (const row of rows) {
      if (!record.lines.includes(row.branch) || row.at > record.at) continue
      if (found !== '' && row.at < at) continue
      found = row.host
      at = row.at
    }

    return found
  }

  /** Least squares `gateSeconds ≈ intercept + slope · changedFiles`, clamped so a fit never prices a line below zero. */
  static fit(pairs: ReadonlyArray<readonly [number, number]>): GateFit {
    if (Array.isReadonlyArrayEmpty(pairs)) return empty()
    const meanX = pairs.reduce((sum, [x]) => sum + x, 0) / pairs.length
    const meanY = pairs.reduce((sum, [, y]) => sum + y, 0) / pairs.length
    const variance = pairs.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0)
    const slope = variance === 0 ? 0 : Math.max(0, pairs.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0) / variance)
    const intercept = Math.max(0, meanY - slope * meanX)
    const error = pairs.reduce((sum, [x, y]) => sum + Math.abs(y - (intercept + slope * x)), 0) / pairs.length

    return { intercept, slope, samples: pairs.length, error, maxChanged: Math.max(...pairs.map(([x]) => x)) }
  }

  /** The book: one fit over every record, then one per lander that gated some of them. */
  static book(input: {
    readonly records: ReadonlyArray<GateRecord>
    readonly changedOf: (sha: string) => number
    readonly hostOf: (record: GateRecord) => string
    readonly now: number
  }): GateFitBook {
    const pairs: Array<readonly [number, number]> = []
    const byHost = new Map<string, Array<readonly [number, number]>>()
    let newest = 0
    for (const record of input.records) {
      const changed = input.changedOf(record.sha)
      if (changed <= 0) continue
      pairs.push([changed, record.gateSeconds])
      const host = input.hostOf(record)
      if (host !== '') {
        const list = byHost.get(host) ?? []
        list.push([changed, record.gateSeconds])
        byHost.set(host, list)
      }
      const millis = Date.parse(record.at.replace(' ', 'T'))
      if (Number.isFinite(millis) && millis / 1000 > newest) newest = Math.floor(millis / 1000)
    }

    return {
      at: newest === 0 ? input.now : newest,
      all: GateFitRules.fit(pairs),
      hosts: new Map(Array.map([...byHost], ([host, list]) => [host, GateFitRules.fit(list)] as const)),
    }
  }

  /** The fit to price a batch with: the lander's own when it has seen five records, else the whole book's. */
  static pick(book: GateFitBook, lander: Option.Option<string>) {
    const host = Option.flatMap(lander, name => Option.fromNullishOr(book.hosts.get(name)))
    if (Option.isSome(host) && host.value.samples >= 5) return host.value

    return book.all
  }

  /**
   * What a line is expected to take: its own last gate when the records name it; else the fit, but only once that fit
   * shows a size effect (a slope over 0.05 s per file) and the line is inside the range it saw; else its own size,
   * `120 s + 2 s per changed file`. A flat fit (the 2026-12-14 records: slope 0.000) says nothing about a big line.
   */
  static price(fit: GateFit, changed: number, recorded = 0) {
    if (recorded > 0) return recorded
    const sized = 120 + 2 * changed
    if (fit.samples < 5 || fit.slope <= 0.05 || changed > fit.maxChanged) return sized

    return Math.max(30, Math.round(fit.intercept + fit.slope * changed))
  }
}

/** `<directory>/gate-fit.json`: written by `landq.sh fit`, read once per batch by the composer. */
export const GateFits = {
  load: (directory: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const text = yield* fs.readFileString(path.join(directory, 'gate-fit.json')).pipe(Effect.option)
      if (Option.isNone(text)) return Option.none<GateFitBook>()
      const decoded = decodeBook(text.value)
      if (Option.isNone(decoded)) return Option.none<GateFitBook>()
      const raw = decoded.value

      return Option.some<GateFitBook>({ at: raw.at ?? 0, all: raw.all ?? empty(), hosts: new Map(Object.entries(raw.hosts ?? {})) })
    }),
  save: (directory: string, book: GateFitBook) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.ignore)
      yield* fs.writeFileString(
        path.join(directory, 'gate-fit.json'),
        `${JSON.stringify({ at: book.at, all: book.all, hosts: Object.fromEntries(book.hosts) }, undefined, 2)}\n`,
      )
    }),
}
