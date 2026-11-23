import { Kernel, layer, type OperationDef, type UnaryKind } from '@maocode/kernel'
import { Effect, Layer } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { SqlClient } from 'effect/sql'
import { threadsCreate, threadsList } from './threads-contract.ts'
import { makeThreadsSqlitePlugin } from './threads-sqlite-plugin.ts'

const statusByTag = new Map([
  ['OperationDenied', 403],
  ['ApprovalRequired', 409],
  ['InvalidInput', 400],
  ['SchemaError', 400],
  ['HttpServerError', 400],
  ['ResolutionError', 500],
  ['StorageFailure', 503],
])

const tagOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string' ? error._tag : 'UnknownError'

const errorResponse = (error: unknown) => {
  const tag = tagOf(error)
  return HttpServerResponse.json({ error: tag, message: error instanceof Error ? error.message : String(error) }, { status: statusByTag.get(tag) ?? 500 })
}

/** Exposes one unary operation as `POST /invoke/<id>`: the contract's schemas decode the body and encode the reply. */
const invokeRoute = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>) =>
  HttpRouter.add(
    'POST',
    `/invoke/${operation.id}`,
    Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(operation.input)
      const kernel = yield* Kernel
      const output = yield* kernel.invoke(operation, input)
      return yield* HttpServerResponse.schemaJson(operation.output)(output)
    }).pipe(Effect.catch(errorResponse)),
  )

/** `POST /invoke/threads.create`, `POST /invoke/threads.list` and `GET /health`; every handler needs the `Kernel`. */
export const operationRoutes = Layer.mergeAll(
  invokeRoute(threadsCreate),
  invokeRoute(threadsList),
  HttpRouter.add('GET', '/health', HttpServerResponse.json({ ok: true })),
)

/**
 * A kernel with the threads plugin over whichever `SqlClient` the profile provides. The Durable Object serves
 * `operationRoutes` with `HttpRouter.toWebHandler`, Node with `HttpRouter.serve`.
 */
export const threadsKernelLayer = (options: { readonly adapter: string }) =>
  Layer.unwrap(Effect.map(SqlClient.SqlClient, sql => layer([makeThreadsSqlitePlugin({ sql, adapter: options.adapter })])))
