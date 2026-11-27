import type { DurableObjectStorage } from '@cloudflare/workers-types'
import type { Plugin } from '@maocode/kernel'
import { hostedKernel } from '@maocode/runtime/hosted'
import { durableObject } from '@maocode/storage-sqlite/durable-object'
import { makePortableThreadsPlugin } from '@maocode/threads/portable'
import { type Authenticated, layerStaticTokens, makeTransportApp } from '@maocode/transport/server'
import { Effect, Layer } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
import type { SqlClient } from 'effect/sql'
import { runKernelProbe } from './kernel-probe.ts'

/**
 * The operations this profile serves over HTTP. `makeTransportApp` reaches every registered operation, so the list is
 * the allow-list: a Cloudflare deployment serves threads, nothing else. Add an id here to expose it.
 */
export const workerExposedOperations: ReadonlyArray<string> = [
  'threads.create',
  'threads.get',
  'threads.list',
  'threads.rename',
  'threads.archive',
  'threads.unarchive',
]

export interface WorkerAppOptions {
  /** The Durable Object storage that backs the kernel (its SQLite database; transactions need the full handle). */
  readonly storage: DurableObjectStorage
  /** The secret binding value. Empty refuses every request, so a missing secret fails closed instead of open. */
  readonly token: string
  /** Participant id reported as `createdBy` on writes. Default `cloudflare-worker`. */
  readonly participantId?: string
  /** Registers extra SQL-only built-ins. Their operations stay private unless explicitly exposed. */
  readonly additionalPlugins?: ReadonlyArray<Plugin<SqlClient.SqlClient>>
  /** Overrides {@link workerExposedOperations}. */
  readonly expose?: ReadonlyArray<string>
  /** Mounts the kernel probe at `GET /probe`. Off by default: a deployment should not expose kernel internals. */
  readonly probe?: boolean
}

const participantOf = (id: string): Authenticated['participant'] => ({ id, kind: 'service' })
const threadsPlugin = makePortableThreadsPlugin()

/**
 * The transport's Fetch app for this Durable Object: its HTTP surface on the catch-all route (auth, `POST /invoke/:id`),
 * plus an unauthenticated `GET /health` for deploys and probes. The kernel and the token table are built once per
 * instance by the layer, so every request reuses one SQLite connection and one kernel generation.
 */
export const makeWorkerApp = (options: WorkerAppOptions) => {
  const token = options.token
  const expose = options.expose ?? workerExposedOperations
  const tokens = new Map<string, Authenticated>(
    token.length === 0 ? [] : [[token, { participant: participantOf(options.participantId ?? 'cloudflare-worker'), scope: {} }]],
  )
  const kernel = hostedKernel({ plugins: [threadsPlugin, ...(options.additionalPlugins ?? [])], storage: durableObject(options.storage) })
  // The transport app is built per request from the services in the route's context; building it costs two lookups.
  // `GET /health` is the transport's own (`health: true`), so the Worker and the VPS answer it identically.
  const transportRoute = HttpRouter.add('*', '/*', () => Effect.flatMap(makeTransportApp({ expose, health: true }), handler => handler))
  // The kernel probe is opt-in; registered before the catch-all so its path always wins.
  const routes =
    options.probe === true
      ? Layer.mergeAll(
          HttpRouter.add(
            'GET',
            '/probe',
            Effect.map(runKernelProbe, results => HttpServerResponse.jsonUnsafe(results)),
          ),
          transportRoute,
        )
      : transportRoute
  return HttpRouter.toWebHandler(routes.pipe(Layer.provideMerge(Layer.mergeAll(kernel, layerStaticTokens(tokens)))), { disableLogger: true })
}
