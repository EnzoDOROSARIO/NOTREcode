import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeNodeHttpServer } from '@maocode/transport'
import { sandboxIndex, buildSandbox } from './serve.ts'

/**
 * `pnpm run sandbox` (`plans/sandbox.md` §4.5): the standalone viewer of every declared scene, built in memory and served
 * on a free loopback port. Its module graph starts here and ends in the viewer, never in `apps/web`: the production build
 * (`apps/web/src/build.ts`) does not read this directory, and `apps/web/test/scenes-production.test.ts` proves no chunk
 * holds it. Nothing connects to a kernel: a scene answers from its fixtures through the fake kernel.
 *
 * One `HttpServer` from the transport's Node factory, no WebSocket: a loopback file server has nothing to upgrade.
 */

/** The built file a URL asks for: `/` is the page, and a URL the page routes itself answers with the page. */
export const fileFor = (files: ReadonlyArray<{ readonly fileName: string; readonly text: string }>, requestUrl: string) => {
  const pathname = new URL(requestUrl, 'http://sandbox.invalid').pathname.replace(/^\//u, '')
  return files.find(file => file.fileName === (pathname === '' ? 'index.html' : pathname)) ?? files.find(file => file.fileName === 'index.html')
}

const contentType = (fileName: string): string => {
  if (fileName.endsWith('.html')) return 'text/html; charset=utf-8'
  if (fileName.endsWith('.css')) return 'text/css; charset=utf-8'
  if (fileName.endsWith('.svg')) return 'image/svg+xml'
  if (fileName.endsWith('.json')) return 'application/json'
  return 'text/javascript; charset=utf-8'
}

const program = Effect.gen(function* () {
  const index = yield* sandboxIndex()
  const files = yield* buildSandbox(index)
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  yield* server.serve(
    Effect.flatMap(HttpServerRequest.HttpServerRequest, request => {
      const found = fileFor(files, request.url)
      if (found === undefined) return Effect.succeed(HttpServerResponse.text('the viewer built no index.html', { status: 500 }))
      return Effect.succeed(HttpServerResponse.text(found.text, { headers: { 'content-type': contentType(found.fileName), 'cache-control': 'no-store' } }))
    }),
  )
  const url = HttpServer.formatAddress(server.address)
  yield* Console.log(`ui scenes viewer: ${url}`)
  yield* Console.log(`${files.length} file(s): ${files.map(file => file.fileName).join(', ')}`)
  yield* Effect.never
})

NodeRuntime.runMain(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))
