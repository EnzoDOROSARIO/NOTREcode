import { SqliteClient } from '@effect/sql-sqlite-do'
import { Effect, Layer } from 'effect'
import { HttpRouter } from 'effect/http'
import { runKernelProbe } from './kernel-probe.ts'
import { operationRoutes, threadsKernelLayer } from './operations-http.ts'

interface DurableObjectContext {
  readonly storage: { readonly sql: SqliteClient.SqliteClientConfig['db'] }
}

interface ThreadsNamespace {
  getByName(name: string): { fetch(request: Request): Promise<Response> }
}

interface WorkerEnv {
  readonly THREADS: ThreadsNamespace
}

/**
 * One kernel per Durable Object instance (one instance per installation), storing threads in the
 * object's own SQLite database. A plain class is enough for `fetch`; RPC would need `extends DurableObject`.
 */
export class ThreadsObject {
  readonly #web

  constructor(context: DurableObjectContext, _env: WorkerEnv) {
    const kernel = threadsKernelLayer({ adapter: 'sqlite-do' }).pipe(Layer.provide(SqliteClient.layer({ db: context.storage.sql })))
    this.#web = HttpRouter.toWebHandler(operationRoutes.pipe(Layer.provideMerge(kernel)), { disableLogger: true })
  }

  fetch(request: Request): Promise<Response> {
    return this.#web.handler(request)
  }
}

export default {
  fetch: (request: Request, env: WorkerEnv): Promise<Response> =>
    new URL(request.url).pathname === '/__probe'
      ? Effect.runPromise(Effect.map(runKernelProbe, results => Response.json(results)))
      : env.THREADS.getByName(request.headers.get('x-maocode-installation') ?? 'default').fetch(request),
}
