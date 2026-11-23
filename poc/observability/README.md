# PoC: observability and explainability

Proves **P12** and acceptance scenario 4 ("explain why an operation chose an implementation, guard verdict, provider or fallback, and what it consumed").

## What it shows

1. **Tracing is a plugin.** [tracing.ts](src/tracing.ts) is one cross-cutting `contributeEach` `around` contribution: every operation, including ones from other plugins, gets an `op <id>` span with participant, scope and correlation id. Without the plugin, operations compile to their implementation and pay nothing.
2. **Why a provider was used.** [models.ts](src/models.ts) falls back from a rate-limited primary provider; the span records `fallback.from`, `fallback.reason` and `model.provider`.
3. **Who consumed what.** A `finalize` contribution meters tokens and cost per participant; `usage.report` is an ordinary operation.
4. **Why a call was refused.** A budget guard (`admit`) denies once the participant's spend reaches the budget; the verdict lands in the `DecisionLog` with the contribution id.
5. **Why the plan looks like this.** `kernel.explain(models.invoke)` lists `admit:models/budget → around:tracing/span → impl → finalize:models/meter`.
6. **Which behavior served a durable run.** A call on a pin (or nested in one, via the kernel's `CurrentPin`) gets a `plan.identity` span attribute: the content address of the plugin set that served it, the same value a durable run stores to resume.

## Run

```sh
pnpm exec vitest run poc/observability
node poc/observability/bench/tracing.ts
```

## Numbers (M-series Mac, Node 24.11.1)

| Call                                                        | ns/call |
| ----------------------------------------------------------- | ------- |
| `usage.report`, no tracing plugin (direct plan)             | 699     |
| `usage.report`, tracing plugin with Effect's default tracer | 4 572   |

The first version cost 8 522 ns traced; composing only the phases a plan uses (instead of one `Effect.gen` per call) halved it. The kernel bench moved from 4 933 to 2 797 ns for admit + around + finalize.

## Limitations

1. The provider is a deterministic stub; the PoC is about attribution, not inference.
2. Usage totals live in memory; a real meter is a storage-backed plugin.
3. No exporter: spans go to Effect's tracer. An OpenTelemetry exporter is a separate plugin.
