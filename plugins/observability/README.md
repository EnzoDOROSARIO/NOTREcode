# @maocode/observability

Tracing, usage attribution and guard-verdict history, all as plugins. Budgets moved to [`@maocode/budgets`](../budgets/README.md). Replaces the retired `poc/observability` spike.

## What it provides

| Export                                                                                                          | Kind                          | What                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracingPlugin`                                                                                                 | plugin                        | One `op <id>` span per operation (`contributeEach` `around`, band `outermost`): `participant.id/kind`, `correlation.id`, `scope.thread/project`, `plan.identity` on pinned calls. Streams get one span.                                                                               |
| `usagePlugin`                                                                                                   | plugin (needs `UsageStore`)   | Implements `usage.record` and `usage.report`.                                                                                                                                                                                                                                         |
| `decisionsPlugin`                                                                                               | plugin (needs `DecisionRing`) | Implements `decisions.recent`. An `Allow` that admitted an `Ask` carries `approvedBy` (the approver, or `envelope:<id>` for an approval envelope; persisted since migration `002`).                                                                                                   |
| `usageRecord` / `usageReport` / `decisionsRecent`                                                               | operation contracts           | `usage.record` (mutation), `usage.report` (query), `decisions.recent` (query).                                                                                                                                                                                                        |
| `UsageStore`, `memoryUsageStore`, `sqlUsageStore`                                                               | service + layers              | Swappable usage storage. The SQL layer needs any `effect/sql` `SqlClient` and migrates itself.                                                                                                                                                                                        |
| `DecisionRing`, `decisionRing({ capacity })`                                                                    | service + layer               | Ring buffer of the last `capacity` (default 256) verdicts; the layer also provides the kernel's `DecisionLog`.                                                                                                                                                                        |
| `sqlDecisionRing({ capacity })`                                                                                 | layer (needs `SqlClient`)     | The same ring, also written to a `decisions` table (newest `capacity` rows) by a background writer, so `decisions.recent` answers across processes; closing the layer writes what is pending, and a read merges this process's not-yet-written verdicts. The runtime profiles use it. |
| `exportingTracer`, `tracerLayer`, `SpanExporter`, `FinishedSpan`                                                | exporter seam                 | Effect's native tracer plus a synchronous hand-off of each ended span to an exporter.                                                                                                                                                                                                 |
| `UsageRecordInput`, `UsageEntry`, `UsageQuery`, `UsageGroup`, `UsageReport`, `DecisionEntry`, `UsageStoreError` | schemas                       | Contract types for callers and other stores.                                                                                                                                                                                                                                          |

### Operations

1. `usage.record` `{ provider, model, participant?, thread?, inputTokens, outputTokens, cachedTokens, costMicros, measured }` → the stored entry. `participant` defaults to the caller, `thread` to the caller's thread scope, `at` comes from the Effect `Clock`. Counts are non-negative integers, checked at the boundary.
2. `usage.report` `{ groupBy: 'participant' | 'thread' | 'model', from?, to?, participant?, thread?, model? }` → `{ groups: [{ key, calls, inputTokens, outputTokens, cachedTokens, costMicros, estimatedCalls }] }`, sorted by key (entries without a thread group under `null`). `from` is inclusive, `to` exclusive, both epoch ms.
3. `decisions.recent` `{ limit? }` → `{ entries: [{ sequence, at, operationId, contribution, verdict, correlationId }] }`, oldest first. A gap in `sequence` means entries were dropped.

## Use

```ts
import { layer as kernelLayer } from '@maocode/kernel'
import { Layer } from 'effect'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { decisionRing, decisionsPlugin, sqlUsageStore, tracerLayer, tracingPlugin, usagePlugin } from '@maocode/observability'

const plugins = [tracingPlugin, usagePlugin, decisionsPlugin]

// Entry point: provide the store, the decision ring and (optionally) an exporter once.
const services = Layer.mergeAll(
  sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: 'maocode.db' }))),
  decisionRing({ capacity: 512 }),
  tracerLayer({ export: span => otelBatcher.push(span) }),
)
const app = kernelLayer(plugins).pipe(Layer.provideMerge(services))
```

A model plugin calls `invoke(usageRecord, { … })` after each provider call, with `measured: false` when it estimated tokens.

## Design decisions (from the retired spike)

1. **Tracing is a plugin.** Without `tracingPlugin`, `kernel.explain(op).direct` stays `true`: an operation nobody extends compiles to its implementation (tested). The bench keeps the spike's numbers: `usage.report` 770–779 ns/call direct, 4 333–4 421 ns with tracing and Effect's default tracer (`node plugins/observability/bench/tracing.ts`, Apple M4, Node 24.11.1, two runs; the spike's bench interleaved with them measured 720–824 and 4 027–4 048 ns).
2. **Spans carry identities, not payloads**: operation id, participant, correlation, scope, `plan.identity` of the pin that served a durable run.
3. **Verdicts go through the kernel's `DecisionLog`.** Guards only return a verdict; the kernel records every non-allow verdict with the contribution id (e.g. `budgets/spend` from `@maocode/budgets`). `decisionRing` is a `DecisionLog` that keeps them for `decisions.recent`.
4. **Budgets left this package** for [`@maocode/budgets`](../budgets/README.md): its guard reads running totals projected from `usage.record` facts instead of one `usage.report` per call (4.2–4.7 ms per call at 20 000 entries against 17–23 µs, its bench).
5. **Exporter seam is Effect's `Tracer`.** `exportingTracer` subclasses `NativeSpan` and hands each ended span to `SpanExporter.export` as a `FinishedSpan` (ids, timing, attributes, status). An OpenTelemetry plugin implements `SpanExporter`, or replaces the `Tracer` layer entirely.
6. **The SQL store migrates itself** with a local helper that writes the same `_migrations (plugin, id)` ledger as the storage plugin's `migrate`, so switching to the shared helper later keeps applied migrations applied.
7. **`@maocode/observability/contracts`** exports the usage and decisions contracts without the SQLite store; the web's Usage panel imports it.

## Open

1. `DecisionLog` is read from the invoking fiber, so `decisionRing` must be provided where callers run (the entry point); a plugin cannot install it. A kernel seam for plugin-provided decision sinks would remove that wiring.
2. Allowed verdicts are not recorded (the kernel records only non-allow verdicts); `decisions.recent` explains refusals, not admissions.
3. No OpenTelemetry exporter yet; only the seam. `SpanExporter.export` is synchronous and must not throw.
4. Swap the local `migrate` for `@maocode/storage-sqlite`'s once it lands.
5. The retired spike's provider fallback attribution (`fallback.from`, `model.provider`) belongs to `plugins/models`; the span is ready for those attributes.
