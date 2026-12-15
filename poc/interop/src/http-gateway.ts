import { Effect, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { WireError } from '@notrecode/kernel/errors'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { isUnaryOperation } from '@notrecode/kernel/operation-kind'
import { contractManifest } from './manifest.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const

const CallerHeaders = Schema.Struct({
  'x-notrecode-participant-id': Schema.optionalKey(Schema.NonEmptyString),
  'x-notrecode-participant-kind': Schema.optionalKey(Schema.Literals(participantKinds)),
  'x-correlation-id': Schema.optionalKey(Schema.NonEmptyString),
})

const encodeWireError = Schema.encodeSync(WireError)
const wireStatus = { OperationDenied: 403, ApprovalRequired: 409, InvalidInput: 400, ResolutionError: 500, PlanDrift: 409, OperationFailed: 422 } as const

const errorResponse = (status: number, error: unknown) => HttpServerResponse.jsonUnsafe({ error }, { status })

/** The kernel decodes, dispatches and encodes; HTTP only maps the caller headers in and the WireError tag to a status out. */
const invokeOverHttp = (kernel: KernelShape, operationId: string) =>
  Effect.gen(function* () {
    const headers = yield* HttpServerRequest.schemaHeaders(CallerHeaders)
    const body = yield* Effect.flatMap(HttpServerRequest.HttpServerRequest, request => request.json)
    const correlationId = headers['x-correlation-id'] ?? WallClock.randomId()
    const invocation = {
      participant: { id: headers['x-notrecode-participant-id'] ?? 'anonymous', kind: headers['x-notrecode-participant-kind'] ?? 'service' },
      scope: {},
      correlationId,
    }
    const outcome = yield* kernel.invokeEncoded(operationId, body).pipe(withInvocation(invocation), Effect.result)

    if (outcome._tag === 'Success') return HttpServerResponse.jsonUnsafe({ output: outcome.success }, { headers: { 'x-correlation-id': correlationId } })
    const failure = outcome.failure
    // A domain error crosses as the operation's own encoded error, so clients validate it against the manifest's error schema.
    return errorResponse(wireStatus[failure._tag], failure._tag === 'OperationFailed' ? failure.error : encodeWireError(failure))
  }).pipe(
    Effect.catchDefect(defect =>
      Effect.succeed(errorResponse(502, { _tag: 'Defect', message: defect instanceof Error ? `${defect.name}: ${defect.message}` : String(defect) })),
    ),
  )

/**
 * Language-neutral entry point: `GET /manifest` returns every contract as JSON Schema, `POST /operations/:id` invokes a unary
 * operation with its canonical JSON input. Callers never import operation code; the manifest is the whole interface.
 */
const gatewayApp = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const path = new URL(request.url, 'http://gateway').pathname
    const operations = yield* kernel.operations
    if (request.method === 'GET' && path === '/manifest') return HttpServerResponse.jsonUnsafe(yield* contractManifest(operations))
    const operationId = /^\/operations\/([\w.-]+)$/.exec(path)?.[1]
    const operation = operations.find(candidate => candidate.id === operationId)
    if (request.method !== 'POST' || !operation)
      return errorResponse(404, { _tag: 'NotFound', message: `no route ${request.method} ${path}; GET /manifest lists operations` })
    if (!isUnaryOperation(operation))
      return errorResponse(501, { _tag: 'NotImplemented', message: `${operation.id} is a ${operation.kind}; this gateway only serves query and mutation` })
    return yield* invokeOverHttp(kernel, operation.id)
  }).pipe(Effect.catch(error => Effect.succeed(errorResponse(400, { _tag: 'BadRequest', message: error.message }))))

/** Serves the gateway on the current `HttpServer` (`NodeHttpServer.layer` at the entry point) for the lifetime of the scope. */
export const serveGateway = Effect.fn('http-gateway serve')(function* (kernel: KernelShape) {
  yield* HttpServer.serveEffect()(gatewayApp(kernel))

  return { url: yield* HttpServer.addressFormattedWith(Effect.succeed) }
})
