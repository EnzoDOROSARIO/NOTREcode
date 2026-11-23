import { Effect, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import {
  type AnyOperation,
  ApprovalRequired,
  InvalidInput,
  type KernelShape,
  OperationDenied,
  ResolutionError,
  type UnaryKind,
  type OperationDef,
  withInvocation,
} from '@maocode/kernel'
import { contractManifest } from './manifest.ts'

const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const

const CallerHeaders = Schema.Struct({
  'x-maocode-participant-id': Schema.optionalKey(Schema.NonEmptyString),
  'x-maocode-participant-kind': Schema.optionalKey(Schema.Literals(participantKinds)),
  'x-correlation-id': Schema.optionalKey(Schema.NonEmptyString),
})

const KernelError = Schema.Union([OperationDenied, ApprovalRequired, ResolutionError, InvalidInput])
const encodeKernelError = Schema.encodeSync(Schema.toCodecJson(KernelError))
const kernelErrorStatus = { OperationDenied: 403, ApprovalRequired: 409, InvalidInput: 400, ResolutionError: 500 } as const

const isUnary = (operation: AnyOperation): operation is OperationDef<unknown, unknown, unknown, UnaryKind> =>
  operation.kind === 'query' || operation.kind === 'mutation'

const errorResponse = (status: number, error: Schema.Json) => HttpServerResponse.jsonUnsafe({ error }, { status })

const invokeOverHttp = (kernel: KernelShape, operation: OperationDef<unknown, unknown, unknown, UnaryKind>) =>
  Effect.gen(function* () {
    const headers = yield* HttpServerRequest.schemaHeaders(CallerHeaders)
    const body = yield* Effect.flatMap(HttpServerRequest.HttpServerRequest, request => request.json)
    const decoded = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(operation.input))(body).pipe(Effect.result)
    if (decoded._tag === 'Failure')
      return errorResponse(400, { _tag: 'InvalidInput', operationId: operation.id, by: 'http-gateway', message: decoded.failure.message })
    const correlationId = headers['x-correlation-id'] ?? crypto.randomUUID()
    const invocation = {
      participant: { id: headers['x-maocode-participant-id'] ?? 'anonymous', kind: headers['x-maocode-participant-kind'] ?? 'service' },
      scope: {},
      correlationId,
    }
    const outcome = yield* kernel.invoke(operation, decoded.success).pipe(withInvocation(invocation), Effect.result)
    if (outcome._tag === 'Success') {
      const output = Schema.encodeSync(Schema.toCodecJson(operation.output))(outcome.success)
      return HttpServerResponse.jsonUnsafe({ output }, { headers: { 'x-correlation-id': correlationId } })
    }
    const failure = outcome.failure
    if (Schema.is(KernelError)(failure)) return errorResponse(kernelErrorStatus[failure._tag], encodeKernelError(failure))
    if (operation.error && Schema.is(operation.error)(failure)) return errorResponse(422, Schema.encodeSync(Schema.toCodecJson(operation.error))(failure))
    return errorResponse(500, { _tag: 'UnknownFailure', message: String(failure) })
  }).pipe(
    Effect.catchDefect(defect =>
      Effect.succeed(errorResponse(502, { _tag: 'Defect', message: defect instanceof Error ? `${defect.name}: ${defect.message}` : String(defect) })),
    ),
  )

/**
 * Language-neutral entry point: `GET /manifest` returns every contract as JSON Schema, `POST /operations/:id` invokes a unary
 * operation with its canonical JSON input. Callers never import operation code; the manifest is the whole interface.
 */
export const gatewayApp = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const path = new URL(request.url, 'http://gateway').pathname
    const operations = yield* kernel.operations
    if (request.method === 'GET' && path === '/manifest') return HttpServerResponse.jsonUnsafe(yield* contractManifest(operations))
    const operationId = /^\/operations\/([\w.-]+)$/.exec(path)?.[1]
    const operation = operations.find(candidate => candidate.id === operationId)
    if (request.method !== 'POST' || !operation)
      return errorResponse(404, { _tag: 'NotFound', message: `no route ${request.method} ${path}; GET /manifest lists operations` })
    if (!isUnary(operation))
      return errorResponse(501, { _tag: 'NotImplemented', message: `${operation.id} is a ${operation.kind}; this gateway only serves query and mutation` })
    return yield* invokeOverHttp(kernel, operation)
  }).pipe(Effect.catch(error => Effect.succeed(errorResponse(400, { _tag: 'BadRequest', message: error.message }))))

/** Serves the gateway on the current `HttpServer` (`NodeHttpServer.layer` at the entry point) for the lifetime of the scope. */
export const serveGateway = Effect.fn('http-gateway serve')(function* (kernel: KernelShape) {
  yield* HttpServer.serveEffect()(gatewayApp(kernel))
  return { url: yield* HttpServer.addressFormattedWith(Effect.succeed) }
})
