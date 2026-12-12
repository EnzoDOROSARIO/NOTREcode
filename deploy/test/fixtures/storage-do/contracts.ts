import { Schema } from 'effect'

/**
 * The one request the fixture Durable Object answers: the name of a `sqlStorageCases` case from
 * `@notrecode/storage/testing`. The name also selects the Durable Object (`getByName`), so every case gets a database
 * nothing else has written to — the cases assume a fresh instance.
 */
export const CaseQuery = 'case'

/** What one case observed in workerd, or what stopped it; the test compares the observation with the Node drivers'. */
export const CaseResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), observation: Schema.Json }),
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
])
export type CaseResult = typeof CaseResult.Type
