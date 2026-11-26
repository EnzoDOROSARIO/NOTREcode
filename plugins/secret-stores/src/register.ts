import { contribute, type Contribution, type EachContribution } from '@maocode/kernel'
import { type SecretBackend, registerSecretBackend, type SecretBackendsReport, secretBackends } from '@maocode/runtime-contracts/secret-backends'
import { Effect, Schema } from 'effect'

/** What `plugins.builtin.secret-stores.config` holds. */
export const SecretStoresOptions = Schema.Struct({
  /** Backend ids in lookup order; ids it does not name follow by their own number (OS keyring 10, vaults 20, file 90). */
  order: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Secret store ids in lookup order; stores it does not name follow by their own number (OS keyring 10, vaults 20, file 90).',
  }),
  /** Where `secrets.set` writes: a backend id, or `auto` (default) for the first ready writable one. */
  writeTo: Schema.optionalKey(Schema.String).annotate({
    description: 'Where `mao secrets set` stores a key: a secret store id, or `auto` (default) for the first ready writable one.',
  }),
})
export type SecretStoresOptions = typeof SecretStoresOptions.Type

/** The configured ids first, in their sequence, then every other backend by its own number. */
export const orderBackends = (backends: ReadonlyArray<SecretBackend>, order: ReadonlyArray<string> | undefined) => {
  const listed = (order ?? []).flatMap(id => backends.filter(backend => backend.id === id))
  const chosen = new Set(listed.map(backend => backend.id))
  const rest = backends.filter(backend => !chosen.has(backend.id)).toSorted((left, right) => left.order - right.order || left.id.localeCompare(right.id))
  return [...listed, ...rest]
}

/**
 * The report's derived fields, recomputed from its rows: a configured order lists those ids first in its sequence, then
 * every other row by its own number. `writeTo` is the configured backend when it is ready and writable, else the first
 * one that is. Pure, so it can run after every backend row exists, whenever that happens.
 */
const arrangeBackends = (options: {
  readonly report: SecretBackendsReport
  readonly order?: ReadonlyArray<string> | undefined
  readonly writeTo?: string | undefined
}): SecretBackendsReport => {
  const configured = (options.order ?? []).flatMap(id => options.report.backends.find(row => row.id === id) ?? [])
  const listed = new Set(configured.map(row => row.id))
  const rest = options.report.backends.filter(row => !listed.has(row.id)).toSorted((left, right) => left.order - right.order || left.id.localeCompare(right.id))
  const backends = [...configured, ...rest]
  const chosen = options.writeTo === undefined ? undefined : backends.find(row => row.id === options.writeTo)
  const writeTo = chosen?.writable === true && chosen.state === 'ready' ? chosen.id : (backends.find(row => row.writable && row.state === 'ready')?.id ?? null)
  return { order: backends.map(row => row.id), writeTo, backends }
}

/**
 * Every contribution one backend list registers: its rows and `secrets.backend.*` impls, plus the `finalize` that
 * applies this plugin's `order` and `writeTo` to the report. It runs in the `outermost` band, which the kernel executes
 * last, so a backend another plugin registers later still lands in the right place.
 */
export const registerSecretStores = (options: {
  readonly backends: ReadonlyArray<SecretBackend>
  readonly order?: ReadonlyArray<string> | undefined
  readonly writeTo?: string | undefined
}): ReadonlyArray<Contribution | EachContribution> => [
  ...options.backends.flatMap(registerSecretBackend),
  contribute(secretBackends).finalize({
    name: 'arrange',
    band: 'outermost',
    map: report => Effect.succeed(arrangeBackends({ report, order: options.order, writeTo: options.writeTo })),
  }),
]
