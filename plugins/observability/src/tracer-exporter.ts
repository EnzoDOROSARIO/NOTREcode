import { type Exit, Layer, Option, Tracer } from 'effect'

/** What an exporter receives once a span ends: identities, timing and attributes, never the span object itself. */
export interface FinishedSpan {
  readonly name: string
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId: string | undefined
  readonly startTimeNanos: bigint
  readonly endTimeNanos: bigint
  readonly attributes: ReadonlyMap<string, unknown>
  readonly status: 'ok' | 'error'
}

/**
 * The exporter seam. An OpenTelemetry (or log, or file) exporter plugin implements `export` and the entry point
 * provides `tracerLayer(exporter)`. `export` runs synchronously when a span ends: batch and ship asynchronously
 * inside the exporter, and never throw.
 */
export interface SpanExporter {
  readonly export: (span: FinishedSpan) => void
}

class ExportingSpan extends Tracer.NativeSpan {
  readonly #exporter: SpanExporter

  constructor(options: ConstructorParameters<typeof Tracer.NativeSpan>[0], exporter: SpanExporter) {
    super(options)
    this.#exporter = exporter
  }

  override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>) {
    super.end(endTime, exit)
    this.#exporter.export({
      name: this.name,
      traceId: this.traceId,
      spanId: this.spanId,
      parentSpanId: Option.getOrUndefined(Option.map(this.parent, parent => parent.spanId)),
      startTimeNanos: this.startTime,
      endTimeNanos: endTime,
      attributes: new Map(this.attributes),
      status: exit._tag === 'Success' ? 'ok' : 'error',
    })
  }
}

/** Effect's native tracer, plus a hand-off of every ended span to `exporter`. */
export const exportingTracer = (exporter: SpanExporter): Tracer.Tracer => Tracer.make({ span: options => new ExportingSpan(options, exporter) })

export const tracerLayer = (exporter: SpanExporter): Layer.Layer<never> => Layer.succeed(Tracer.Tracer, exportingTracer(exporter))
