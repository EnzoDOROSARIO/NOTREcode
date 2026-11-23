// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.layer takes the node:http server factory; no factory-free variant exists in @effect/platform-node 4.1.5
import { createServer } from 'node:http'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Config, Effect, Layer } from 'effect'
import { HttpRouter, HttpServer } from 'effect/http'
import { operationRoutes, threadsKernelLayer } from './operations-http.ts'

/** VPS profile: the same plugin and HTTP contract as the Durable Object, over `@effect/sql-sqlite-node` and `NodeHttpServer`. */
export const nodeServerLayer = (options: { readonly databasePath: string; readonly port: number }) =>
  HttpRouter.serve(operationRoutes, { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provide(threadsKernelLayer({ adapter: 'sqlite-node' })),
    Layer.provide(SqliteClient.layer({ filename: options.databasePath })),
    Layer.provideMerge(NodeHttpServer.layer(createServer, { port: options.port })),
  )

if (import.meta.main) {
  Layer.unwrap(
    Effect.map(
      Config.all({
        databasePath: Config.String('MAOCODE_DB').pipe(Config.withDefault('maocode.db')),
        port: Config.Port('PORT').pipe(Config.withDefault(3000)),
      }),
      nodeServerLayer,
    ),
  ).pipe(HttpServer.withLogAddress, Layer.launch, NodeRuntime.runMain)
}
