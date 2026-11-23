import { Effect } from 'effect'
import { type DurableObjectSql, durableObjectSqliteDriver } from './durable-object-sqlite-driver.ts'
import { runKernelProbe } from './kernel-probe.ts'
import { makeOperationsWebHandler } from './operations-http.ts'
import { makeThreadsSqlitePlugin } from './threads-sqlite-plugin.ts'

interface DurableObjectContext {
  readonly storage: { readonly sql: DurableObjectSql }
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
  readonly #web: ReturnType<typeof makeOperationsWebHandler>

  constructor(context: DurableObjectContext, _env: WorkerEnv) {
    this.#web = makeOperationsWebHandler({ plugins: [makeThreadsSqlitePlugin({ driver: durableObjectSqliteDriver(context.storage.sql) })] })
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
