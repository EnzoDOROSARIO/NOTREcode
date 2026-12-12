/**
 * The transport's browser-safe entry: the frame protocol and the platform-neutral HTTP app, without the Node bindings
 * (`node-server.ts`, the repository's only `node:http` import). Relay host code that a page loads takes `serveSocket`
 * and `Authenticate` from here, so no page ever pulls the Node HTTP server in; `@notrecode/transport` keeps re-exporting
 * everything, `makeNodeHttpServer` and `serve` included, for the code that runs on Node.
 */
export { Authenticate, layerStaticTokens, type Authenticated } from './authenticate.ts'
export { makeConnectionRegistry, type ConnectionRegistry, type SessionRecord } from './connections.ts'
export { Unauthenticated } from './errors.ts'
export { ClientInfo } from './protocol.ts'
export { makeTransportApp, serveSocket, type TransportOptions } from './server.ts'
