import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { tracesGet, tracesList } from '@maocode/observability/traces'
import { Schema } from 'effect'

/**
 * The traces the local store kept, one row per top-level call: what it was, how long it took, how many spans it holds
 * and where it ran. `s` reads the picked trace and shows its span tree, indented by depth. Identities and counts only,
 * as the tracing plugin keeps them: a row never carries a payload.
 */

const Listed = Schema.Struct({
  traces: Schema.Array(
    Schema.Struct({
      traceId: Schema.String,
      name: Schema.String,
      operationId: Schema.NullOr(Schema.String),
      durationMs: Schema.Number,
      spans: Schema.Int,
      errors: Schema.Int,
      thread: Schema.NullOr(Schema.String),
      runId: Schema.NullOr(Schema.String),
    }),
  ),
})

const Tree = Schema.Struct({
  name: Schema.String,
  durationMs: Schema.Number,
  spans: Schema.Int,
  errors: Schema.Int,
  tree: Schema.Array(Schema.Struct({ indent: Schema.String, name: Schema.String, status: Schema.Literals(['ok', 'error']), durationMs: Schema.Number })),
})

const RowKey = Schema.Struct({ traceId: Schema.String })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).traceId

/** Milliseconds under a second, seconds above it: a turn reads `1.24 s`, a store read reads `3.2 ms`. */
const duration = (millis: number) => (millis < 1_000 ? `${millis.toFixed(1)} ms` : `${(millis / 1_000).toFixed(2)} s`)

const place = (trace: { readonly thread: string | null; readonly runId: string | null }) =>
  trace.runId !== null ? `run ${trace.runId}` : trace.thread !== null ? `thread ${trace.thread}` : 'no thread'

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Listed, output).traces.map(trace => ({
    key: trace.traceId,
    label: `${trace.errors > 0 ? '✗' : '·'} ${trace.name}`,
    detail: `${trace.spans} ${trace.spans === 1 ? 'span' : 'spans'} · ${duration(trace.durationMs)} · ${place(trace)}`,
    data: { traceId: trace.traceId },
  }))

/** The span tree: one line per span in depth-first order, its own duration and a mark on the failed ones. */
const treeText = (output: Schema.Json): string => {
  const detail = ScreenSpecs.decode(Tree, output)
  return [
    `${detail.name} · ${detail.spans} ${detail.spans === 1 ? 'span' : 'spans'} · ${duration(detail.durationMs)} · ${detail.errors === 0 ? 'ok' : `${detail.errors} ${detail.errors === 1 ? 'error' : 'errors'}`}`,
    ...detail.tree.map(span => `${span.indent}${span.name}  ${duration(span.durationMs)}${span.status === 'error' ? ' ✗' : ''}`),
  ].join('\n')
}

/** The stored traces, newest first, and the span tree of the picked one on `s`. */
const tracesScreen: ScreenSpec = {
  id: 'traces',
  title: 'Traces',
  slash: 'traces',
  load: { operation: tracesList.id, input: () => ({ limit: 50 }) },
  // A local install runs the same plugins as `mao`, so the screen is offered and says what to turn on; a remote one
  // shows it only while it exposes the read (stored spans are an admin read).
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === tracesList.id),
  rows,
  actions: [
    {
      key: 's',
      label: 'Spans',
      operation: tracesGet.id,
      input: row => ({ traceId: keyOf(row) }),
      confirm: false,
      after: 'result',
      format: treeText,
    },
  ],
}

export default tracesScreen
