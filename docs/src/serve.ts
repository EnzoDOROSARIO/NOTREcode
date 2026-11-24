#!/usr/bin/env node
import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { makeNodeHttpServer } from '@maocode/transport'
import { Console, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { runDocs } from './main.ts'

const usage = `pnpm run docs:serve             serve docs/dist on http://127.0.0.1:4173 (builds it first when missing)
  --port <n>                    listen on <n>; 0 picks a free port
  --host <h>                    bind <h> (default 127.0.0.1; put TLS in front of anything public)`

class ServeFailed extends Schema.TaggedError<ServeFailed>()('ServeFailed', { message: Schema.String, hint: Schema.String }) {}

const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
])

const contentTypeOf = (file: string) => contentTypes.get(file.slice(file.lastIndexOf('.'))) ?? 'application/octet-stream'

/** The site file a request asks for, or `undefined` when it is malformed or tries to leave the site. */
const requestedFile = (url: string) => {
  const raw = url.split('?')[0] ?? ''
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return undefined
  }
  const segments = decoded.split('/').filter(segment => segment !== '' && segment !== '.')
  if (segments.some(segment => segment === '..')) return undefined
  return (decoded.endsWith('/') ? [...segments, 'index.html'] : segments).join('/')
}

/**
 * The static site as an HTTP app: `GET /` and `GET /<page>.html` from `root`, read through the file system so no
 * `HttpPlatform` layer is needed. Anything else is a 404, never a directory listing.
 */
const makeDocsApp = Effect.fn('docs app')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = (status: number, body: string) => HttpServerResponse.text(body, { status, contentType: 'text/plain; charset=utf-8' })
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method !== 'GET') return text(405, 'only GET\n')
    const requested = requestedFile(request.url)
    if (requested === undefined) return text(400, 'bad request\n')
    const bytes = yield* Effect.option(fs.readFile(path.join(root, requested)))
    if (Option.isNone(bytes)) return text(404, `not found: /${requested}\n`)
    return HttpServerResponse.uint8Array(bytes.value, { contentType: contentTypeOf(requested) })
  }).pipe(Effect.catchCause(cause => Effect.as(Effect.logError(`${root} failed`, cause), text(500, 'internal error\n'))))
})

/** Binds the site on Node, `127.0.0.1` and a free port unless told otherwise; closing the scope stops it. */
const serveDocs = Effect.fn('docs serve')(function* (options: { readonly root: string; readonly port: number; readonly host: string }) {
  const app = yield* makeDocsApp(options.root)
  const server = yield* makeNodeHttpServer({ port: options.port, host: options.host })
  yield* server.serve(app)
  return { url: HttpServer.formatAddress(server.address) }
})

const portArgument = (value: string | undefined) =>
  Effect.gen(function* () {
    if (value === undefined) return yield* new ServeFailed({ message: '--port needs a value', hint: usage })
    const port = Number(value)
    if (!Number.isInteger(port) || port < 0 || port > 65_535)
      return yield* new ServeFailed({ message: `--port must be a port number, not ${value}`, hint: usage })
    return port
  })

const program = Effect.gen(function* () {
  const args = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '--')
  let port = 4173
  let host = '127.0.0.1'
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]
    const value = args[index + 1]
    if (name === '--port') port = yield* portArgument(value)
    else if (name === '--host' && value !== undefined) host = value
    else return yield* new ServeFailed({ message: `unknown argument ${name ?? '(none)'}`, hint: usage })
  }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repo = path.resolve(yield* path.fromFileUrl(new URL('../..', import.meta.url)))
  const root = path.join(repo, 'docs', 'dist')
  if (!(yield* fs.exists(path.join(root, 'index.html')))) {
    yield* Console.log('docs/dist is missing: building the site first (pnpm run docs:build)')
    yield* runDocs('build')
  }
  const served = yield* serveDocs({ root, port, host })
  yield* Console.log(`docs: ${served.url}`)
  return yield* Effect.never
}).pipe(Effect.catchTag('ServeFailed', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))))

if (import.meta.main) program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
