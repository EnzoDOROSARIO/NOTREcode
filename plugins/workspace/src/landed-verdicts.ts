import { GeneratedPaths } from '@notrecode/runtime-contracts/generated-paths'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Deferred, Effect, type FileSystem, Option, type Path, Schema, Semaphore } from 'effect'

/**
 * Whether one commit carries another's change: the answers of the landed-copy rule, one per pair of commit ids. A commit
 * id names its content, so an answer stays true for as long as the rule does.
 */
export interface LandedVerdicts {
  /** The answer kept for `copy` against `candidate`, or undefined when the pair was never compared. */
  readonly known: (copy: string, candidate: string) => Effect.Effect<boolean | undefined>
  /**
   * Runs `ask` for a pair nobody compared yet and keeps its answer in memory; undefined is no answer and is not kept.
   * At most `comparisonsAtOnce` run at a time over every read that shares these answers.
   */
  readonly compare: <E, R>(copy: string, candidate: string, ask: Effect.Effect<boolean | undefined, E, R>) => Effect.Effect<boolean | undefined, E, R>
  readonly add: (verdicts: ReadonlyArray<LandedVerdict>) => Effect.Effect<void>
}

export interface LandedVerdict {
  readonly copy: string
  readonly candidate: string
  readonly same: boolean
}

/** How many pairs stay: several times what a busy repository's work view compares, in about 1 MB. */
const pairsKept = 10_000

/** Each comparison is a jj process, and the first read of a large repository needs hundreds: several views opened at once share these places. */
export const comparisonsAtOnce = 4

/** What the kept answers rest on. Raise the number when the comparison in `landed-copies.ts` changes. */
const rule = `1\n${GeneratedPaths.rule}`

const VerdictsFile = Schema.fromJsonString(Schema.Struct({ rule: Schema.String, verdicts: Schema.Record(Schema.String, Schema.Boolean) }))
const decodeVerdicts = Schema.decodeUnknownOption(VerdictsFile)

const pairOf = (copy: string, candidate: string) => `${copy}>${candidate}`

/** Adds an answer as the newest and drops the oldest ones past `kept`. */
const keep = (pairs: Map<string, boolean>, pair: string, same: boolean, kept: number) => {
  pairs.delete(pair)
  pairs.set(pair, same)
  for (const oldest of pairs.keys()) {
    if (pairs.size <= kept) break
    pairs.delete(oldest)
  }
}

/** `LandedVerdicts.compare` over `pairs`. A read that asks for a pair another one is comparing waits for that answer, without taking a place. */
const comparing = (pairs: Map<string, boolean>, kept: number): LandedVerdicts['compare'] => {
  const places = Semaphore.makeUnsafe(comparisonsAtOnce)
  const running = new Map<string, Deferred.Deferred<void>>()
  const compare: LandedVerdicts['compare'] = (copy, candidate, ask) =>
    Effect.uninterruptibleMask(restore =>
      Effect.suspend(() => {
        const pair = pairOf(copy, candidate)
        const known = pairs.get(pair)
        if (known !== undefined) return Effect.succeed(known)
        const other = running.get(pair)
        // The other read may have found no answer, or its viewer left: then this one asks itself.
        if (other !== undefined) return restore(Effect.andThen(Deferred.await(other), compare(copy, candidate, ask)))
        const finished = Deferred.makeUnsafe<void>()
        running.set(pair, finished)

        return restore(places.withPermits(1)(ask)).pipe(
          Effect.tap(same => Effect.sync(() => (same === undefined ? undefined : keep(pairs, pair, same, kept)))),
          Effect.ensuring(
            Effect.suspend(() => {
              running.delete(pair)
              return Deferred.succeed(finished, undefined)
            }),
          ),
        )
      }),
    )

  return compare
}

/** The answers in memory only, for a kernel without an installation home. */
export const memoryVerdicts = (kept = pairsKept): LandedVerdicts => {
  const pairs = new Map<string, boolean>()

  return {
    known: (copy, candidate) => Effect.sync(() => pairs.get(pairOf(copy, candidate))),
    compare: comparing(pairs, kept),
    add: verdicts =>
      Effect.sync(() => {
        for (const verdict of verdicts) keep(pairs, pairOf(verdict.copy, verdict.candidate), verdict.same, kept)
      }),
  }
}

/**
 * The answers in memory and in `file`, so the first read after a restart compares only what is new. The file is a cache:
 * one that is missing, damaged or written under another rule counts as empty, and one that cannot be written costs a
 * comparison after the next restart, never an answer.
 */
export const fileVerdicts = Effect.fn('landed verdicts file')(function* (
  deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path },
  file: string,
  kept = pairsKept,
) {
  const { fs, path } = deps
  const stored = fs.readFileString(file).pipe(
    Effect.map(text => Option.getOrUndefined(Option.filter(decodeVerdicts(text), found => found.rule === rule))),
    Effect.orElseSucceed(() => undefined),
  )
  const pairs = new Map<string, boolean>()
  // What the file holds counts as older than what this process found, so a full memory never drops its newest answers.
  const merge = Effect.map(stored, found => {
    const own = [...pairs]
    pairs.clear()
    for (const [pair, same] of [...Object.entries(found?.verdicts ?? {}), ...own]) keep(pairs, pair, same, kept)
  })
  // Read on first use: a boot that never lists a history does not open the file.
  const loaded = yield* Effect.cached(merge)
  const write = Effect.gen(function* () {
    // Another process of this installation (a `notre` command beside the server) may have added answers since.
    yield* merge
    const text = JSON.stringify({ rule, verdicts: Object.fromEntries(pairs) } satisfies typeof VerdictsFile.Type)
    const staged = `${file}.${WallClock.randomId()}`
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(staged, text).pipe(
      Effect.andThen(fs.rename(staged, file)),
      Effect.onError(() => Effect.ignore(fs.remove(staged, { force: true }))),
    )
  }).pipe(Effect.ignore)

  return {
    known: (copy, candidate) => Effect.map(loaded, () => pairs.get(pairOf(copy, candidate))),
    compare: comparing(pairs, kept),
    add: verdicts =>
      verdicts.length === 0
        ? Effect.void
        : Effect.andThen(
            loaded,
            Effect.suspend(() => {
              for (const verdict of verdicts) keep(pairs, pairOf(verdict.copy, verdict.candidate), verdict.same, kept)
              return write
            }),
          ),
  } satisfies LandedVerdicts
})
