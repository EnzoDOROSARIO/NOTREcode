import { Deferred, Effect, Exit, Option, Schema } from 'effect'
import { PickerCatalog } from './picker-rows.ts'

/**
 * The model picker's shared catalog cache: the last agents, models and accounts a picker drew, kept per host in memory
 * for every picker of the page and in `localStorage` for a reload or another tab. Opening draws it at once and a
 * background read refreshes it in place; the same read asked for twice at the same time is one request.
 */

const storagePrefix = 'notrecode.modelsPicker.catalog.v1:'
const storageKey = (host: string) => `${storagePrefix}${encodeURIComponent(host)}`

const StoredCatalog = Schema.Struct({
  version: Schema.Literal(1),
  /** Whether the answer came from a read that asks providers or CLIs (`models.list { read: true }`, `agents.list { readModels: true }`). */
  complete: Schema.Boolean,
  catalog: PickerCatalog,
})
type StoredCatalog = typeof StoredCatalog.Type

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredCatalog))
const encodeStored = Schema.encodeSync(Schema.fromJsonString(StoredCatalog))

const entries = new Map<string, StoredCatalog>()
const parsed = new Map<string, { readonly raw: string; readonly value: StoredCatalog }>()
/** Hosts whose latest entry could not reach `localStorage` (quota or storage refused). */
const localOnly = new Set<string>()

const storedOf = (host: string): StoredCatalog | undefined => {
  if (localOnly.has(host)) return entries.get(host)
  const key = storageKey(host)
  try {
    const raw = globalThis.localStorage?.getItem(key)
    if (raw !== null && raw !== undefined) {
      const last = parsed.get(host)
      if (last?.raw === raw) return last.value
      const decoded = Option.getOrNull(decodeStored(raw))
      if (decoded !== null) {
        parsed.set(host, { raw, value: decoded })
        entries.set(host, decoded)
        return decoded
      }
    }
  } catch {
    // Storage refused: this page keeps what it wrote in memory.
  }
  return entries.get(host)
}

/** The catalog a picker may draw at once, before any read answers; `undefined` when nothing was kept for `host`. */
export const readCatalogCache = (host: string): PickerCatalog | undefined => storedOf(host)?.catalog

/** Keeps `catalog` as this host's kept catalog when it is at least as complete as what was kept before. */
const rememberCatalog = (input: { readonly host: string; readonly complete: boolean; readonly catalog: PickerCatalog }) => {
  const existing = storedOf(input.host)
  if (existing !== undefined && existing.complete && !input.complete) return
  const value: StoredCatalog = { version: 1, complete: input.complete, catalog: input.catalog }
  const raw = encodeStored(value)
  entries.set(input.host, value)
  parsed.set(input.host, { raw, value })
  try {
    globalThis.localStorage?.setItem(storageKey(input.host), raw)
    localOnly.delete(input.host)
  } catch {
    localOnly.add(input.host)
  }
}

type CatalogOutcome = { readonly ok: true; readonly catalog: PickerCatalog } | { readonly ok: false; readonly message: string }

const flightKey = (input: { readonly host: string; readonly read: boolean; readonly readModels: boolean }) =>
  JSON.stringify([input.host, input.read, input.readModels])

const flights = new Map<string, Deferred.Deferred<CatalogOutcome>>()

/**
 * One catalog read per host and kind at a time: the first picker asks, every picker waiting on it gets the same
 * answer, and a successful answer fills the cache the next open draws from.
 */
export const loadCatalog = (input: {
  readonly host: string
  readonly read: boolean
  readonly readModels: boolean
  readonly load: Effect.Effect<CatalogOutcome>
}): Effect.Effect<CatalogOutcome> =>
  Effect.suspend(() => {
    const key = flightKey(input)
    const running = flights.get(key)
    if (running !== undefined) return Deferred.await(running)
    return Effect.gen(function* () {
      const flight = yield* Deferred.make<CatalogOutcome>()
      flights.set(key, flight)
      const answer = Effect.gen(function* () {
        const exit = yield* Effect.exit(input.load)
        if (Exit.isSuccess(exit) && exit.value.ok) {
          rememberCatalog({ host: input.host, complete: input.read || input.readModels, catalog: exit.value.catalog })
        }
        yield* Deferred.done(flight, exit)
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (flights.get(key) === flight) flights.delete(key)
          }),
        ),
      )
      yield* Effect.forkDetach(answer, { startImmediately: true })
      return yield* Deferred.await(flight)
    })
  })
