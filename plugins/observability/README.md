# @maocode/observability

Tracing, usage attribution, spend budgets and guard-verdict history, all as plugins. Replaces the retired `poc/observability` spike.

## What it provides

| Export                                                                                                          | Kind                          | What                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracingPlugin`                                                                                                 | plugin                        | One `op <id>` span per operation (`contributeEach` `around`, band `outermost`): `participant.id/kind`, `correlation.id`, `scope.thread/project`, `plan.identity` on pinned calls. Streams get one span.                                                                               |
| `usagePlugin`                                                                                                   | plugin (needs `UsageStore`)   | Implements `usage.record` and `usage.report`.                                                                                                                                                                                                                                         |
| `budgetsPlugin({ operations, budgets })`                                                                        | plugin                        | `admit` guard `budgets/spend` on the listed operations; denies once a participant's or thread's spend reaches its budget. Reads spend through `usage.report`.                                                                                                                         |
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
import { budgetsPlugin, decisionRing, decisionsPlugin, sqlUsageStore, tracerLayer, tracingPlugin, usagePlugin } from '@maocode/observability'

const plugins = [
  tracingPlugin,
  usagePlugin,
  decisionsPlugin,
  budgetsPlugin({ operations: ['models.invoke'], budgets: [{ subject: 'participant', limitMicros: 5_000_000, windowMillis: 86_400_000 }] }),
]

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
3. **Verdicts go through the kernel's `DecisionLog`.** The budget guard only returns a verdict; the kernel records every non-allow verdict with the contribution id (`budgets/spend`). `decisionRing` is a `DecisionLog` that keeps them for `decisions.recent`.
4. **Budgets read spend through the `usage.report` contract**, not the store, so any usage implementation works. They fail closed: if spend cannot be read, the call is denied with a recovery hint. `usage.*` operations are never guarded (the guard calls `usage.report`).
5. **Exporter seam is Effect's `Tracer`.** `exportingTracer` subclasses `NativeSpan` and hands each ended span to `SpanExporter.export` as a `FinishedSpan` (ids, timing, attributes, status). An OpenTelemetry plugin implements `SpanExporter`, or replaces the `Tracer` layer entirely.
6. **The SQL store migrates itself** with a local helper that writes the same `_migrations (plugin, id)` ledger as the storage plugin's `migrate`, so switching to the shared helper later keeps applied migrations applied.

## Open

1. `DecisionLog` is read from the invoking fiber, so `decisionRing` must be provided where callers run (the entry point); a plugin cannot install it. A kernel seam for plugin-provided decision sinks would remove that wiring.
2. Allowed verdicts are not recorded (the kernel records only non-allow verdicts); `decisions.recent` explains refusals, not admissions.
3. Each guarded call runs one `usage.report` per applicable budget. Fine for model calls; a hot operation would want cached running totals.
4. Spend counts recorded usage only: a call in flight is not counted until it records, so concurrent calls can overshoot a budget by their own cost.
5. No OpenTelemetry exporter yet; only the seam. `SpanExporter.export` is synchronous and must not throw.
6. Swap the local `migrate` for `@maocode/storage-sqlite`'s once it lands.
7. The retired spike's provider fallback attribution (`fallback.from`, `model.provider`) belongs to `plugins/models`; the span is ready for those attributes.
