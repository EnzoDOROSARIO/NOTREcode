import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * A frozen list: today's offenders of one composition guard, which may only shrink. A list guard freezes the offending
 * keys (`packages/runtime → @notrecode/runs`); a counted guard freezes a number per key (`apps/web/src/main.ts: 4`), and a
 * key may go down but never up.
 */
const FrozenFile = Schema.Struct({
  regenerate: Schema.String,
  offenders: Schema.Union([Schema.Array(Schema.String), Schema.Record(Schema.String, Schema.Number)]),
})

/** What a scan found: each offending key with how many times it offends (1 for a list guard). */
export type Offenders = ReadonlyMap<string, number>

/** A found key the list does not hold (or above its frozen count), and a frozen key that offends less than frozen. */
interface Verdict {
  readonly grown: ReadonlyArray<string>
  readonly stale: ReadonlyArray<string>
}

const verdictOf = (options: { readonly found: Offenders; readonly frozen: Offenders; readonly counted: boolean }): Verdict => {
  const label = (key: string, found: number, frozen: number) => (options.counted ? `${key} (${found}, frozen ${frozen})` : key)
  return {
    grown: [...options.found]
      .filter(([key, count]) => count > (options.frozen.get(key) ?? 0))
      .map(([key, count]) => label(key, count, options.frozen.get(key) ?? 0)),
    stale: [...options.frozen]
      .filter(([key, count]) => (options.found.get(key) ?? 0) < count)
      .map(([key, count]) => label(key, options.found.get(key) ?? 0, count)),
  }
}

/** A guard with no list yet has frozen nothing, so every offender it finds is new. */
const read = Effect.fn('frozen read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const none: Offenders = new Map()
  if (!(yield* fs.exists(file))) return none
  const frozen = yield* fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(FrozenFile))))
  const offenders = frozen.offenders

  return Array.isArray(offenders) ? new Map(offenders.map(key => [key, 1] as const)) : new Map(Object.entries(offenders))
})

const write = Effect.fn('frozen write')(function* (options: {
  readonly file: string
  readonly found: Offenders
  readonly counted: boolean
  readonly regenerate: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const keys = [...options.found.keys()].toSorted()
  const offenders = options.counted ? Object.fromEntries(keys.map(key => [key, options.found.get(key) ?? 0])) : keys
  yield* fs.makeDirectory(path.dirname(options.file), { recursive: true })
  yield* fs.writeFileString(options.file, `${JSON.stringify({ regenerate: options.regenerate, offenders }, null, 2)}\n`)
})

/** Reading, judging and rewriting a frozen list. */
export class Frozen {
  static readonly verdict = verdictOf
  static readonly read = read
  static readonly write = write
}
