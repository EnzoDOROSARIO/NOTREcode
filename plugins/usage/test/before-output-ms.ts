import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'

/** The usage tables as `022` left them, without the time the model wrote, and no trigger yet that adds a call up. */
export const beforeOutputMs = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  for (const name of ['usage_hours_counted', 'usage_hours_sealed', 'usage_thread_sums_added', 'usage_thread_sums_changed', 'usage_thread_sums_removed'])
    yield* sql`DROP TRIGGER ${sql(name)}`
  yield* sql`ALTER TABLE usage_entries DROP COLUMN output_ms`
  for (const table of ['usage_hours', 'usage_thread_sums'])
    for (const column of ['output_ms', 'timed_output_tokens']) yield* sql`ALTER TABLE ${sql(table)} DROP COLUMN ${sql(column)}`
  yield* sql`DELETE FROM _migrations WHERE id = '023_usage_output_ms'`
})
