import { Kernel, layer, WireError } from '@maocode/kernel'
import { Effect, Layer, Option, Schema } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
import { threadsSqlitePlugin } from './threads-sqlite-plugin.ts'

const InvokeRequest = Schema.Struct({ pathParams: Schema.Struct({ id: Schema.String }), body: Schema.Unknown })

/** An operation's own failure crosses encoded; its `_tag` picks the status. */
const FailureTag = Schema.Struct({ _tag: Schema.String })
const failureStatus = new Map([['StorageFailure', 503]])

const statusOf = (error: WireError): number => {
  switch (error._tag) {
    case 'OperationDenied':
      return 403
    case 'ApprovalRequired':
    case 'PlanDrift':
      return 409
    case 'InvalidInput':
      return 400
    case 'ResolutionError':
      return error.kind === 'UnknownOperation' ? 404 : 500
    case 'OperationFailed':
      return Option.match(Schema.decodeUnknownOption(FailureTag)(error.error), { onNone: () => 500, onSome: failure => failureStatus.get(failure._tag) ?? 500 })
  }
}

const wireResponse = (error: WireError) =>
  Effect.map(Schema.encodeEffect(WireError)(error), body => HttpServerResponse.jsonUnsafe(body, { status: statusOf(error) }))

/**
 * `POST /invoke/<operation id>` for every unary operation the kernel has: the kernel decodes the body with the
 * operation's input Schema, runs guards, and encodes the output and errors. `GET /health`.
 */
export const operationRoutes = Layer.mergeAll(
  HttpRouter.add(
    'POST',
    '/invoke/:id',
    Effect.gen(function* () {
      const request = yield* HttpRouter.schemaJson(InvokeRequest)
      const kernel = yield* Kernel
      return HttpServerResponse.jsonUnsafe(yield* kernel.invokeEncoded(request.pathParams.id, request.body))
    }).pipe(
      Effect.catchTags({
        HttpServerError: error => Effect.succeed(HttpServerResponse.jsonUnsafe({ _tag: 'BadRequest', message: error.message }, { status: 400 })),
        SchemaError: error => Effect.succeed(HttpServerResponse.jsonUnsafe({ _tag: 'BadRequest', message: error.message }, { status: 400 })),
      }),
      Effect.catch(wireResponse),
      Effect.orDie,
    ),
  ),
  HttpRouter.add('GET', '/health', HttpServerResponse.json({ ok: true })),
)

/**
 * A kernel with the threads plugin over whichever `SqlClient` the profile provides. The Durable Object serves
 * `operationRoutes` with `HttpRouter.toWebHandler`, Node with `HttpRouter.serve`.
 */
export const threadsKernelLayer = (options: { readonly adapter: string }) => layer([threadsSqlitePlugin(options)])
