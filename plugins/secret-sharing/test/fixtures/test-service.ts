// oxlint-disable-next-line no-restricted-imports -- the holder sends to https only, and Effect's HTTP server has no TLS listener
import { createServer } from 'node:https'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** A self-signed certificate for `localhost`, made for this test alone. */
export const makeCertificate = Effect.fn('test certificate')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const files = { key: path.join(directory, 'service.key'), cert: path.join(directory, 'service.crt'), config: path.join(directory, 'service.cnf') }
  yield* fs.writeFileString(
    files.config,
    '[req]\ndistinguished_name=name\nx509_extensions=ext\nprompt=no\n[name]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\nbasicConstraints=critical,CA:TRUE\n',
  )
  const made = yield* spawner.exitCode(
    ChildProcess.make(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', files.config, '-keyout', files.key, '-out', files.cert],
      { stdout: 'ignore', stderr: 'ignore' },
    ),
  )
  if (made !== 0) return yield* Effect.die('openssl made no certificate')

  return { key: yield* fs.readFileString(files.key), cert: yield* fs.readFileString(files.cert), certFile: files.cert }
})

export interface Received {
  readonly method: string
  readonly url: string
  readonly authorization: string
}

const jsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))
const each = (text: string, spell: (hex: string, character: string) => string) =>
  [...text].map(character => spell(character.charCodeAt(0).toString(16).padStart(2, '0'), character)).join('')

/** Every spelling the holder promises to take out, one per line. */
export const spellings = (key: string) => [
  key,
  `Bearer ${key}`,
  encodeURIComponent(key),
  encodeURIComponent(encodeURIComponent(key)),
  each(key, hex => `%${hex}`),
  jsonText(key),
  jsonText(jsonText(key)),
  key.replaceAll('/', String.raw`\/`),
  each(key, hex => String.raw`\u00${hex}`),
  each(key, (hex, character) => (/[a-z]/u.test(character) ? String.raw`\x${hex.toUpperCase()}` : character)),
  each(key, hex => `&#x${hex};`),
  each(key, (_, character) => `&#${String(character.charCodeAt(0))};`),
  key.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
  each(key, hex => hex),
  each(key, hex => hex.toUpperCase()),
  each(key, hex => `${hex}:`),
  ...['', 'a', 'ab', 'user:'].flatMap(before => ['', 'z', 'zz'].map(after => Base64.encode(`${before}${key}${after}`))),
  encodeURIComponent(Base64.encode(key)),
]

/** An HTTPS service that answers in every way that could hand the key back, and remembers what reached it. */
export const startTestService = Effect.fn('test service')(function* (certificate: { readonly key: string; readonly cert: string }) {
  const received: Array<Received> = []
  const server = createServer({ key: certificate.key, cert: certificate.cert }, (request, response) => {
    const url = request.url ?? ''
    const authorization = request.headers.authorization ?? ''
    received.push({ method: request.method ?? '', url, authorization })
    const key = authorization.replace('Bearer ', '')
    const say = (status: number, headers: Record<string, string>, body: string | Uint8Array) => {
      response.writeHead(status, headers)
      response.end(body)
    }
    if (url.startsWith('/v1/echo'))
      return say(200, { 'content-type': 'application/json', 'x-seen': key }, jsonText({ hello: 'agent', headers: request.headers }))
    if (url === '/v1/spellings') return say(200, { 'content-type': `text/plain; note=${key}` }, spellings(key).join('\n'))
    if (url === '/v1/denied') return say(401, { 'content-type': 'text/plain' }, `bad key ${key}`)
    if (url === '/v1/redirect') return say(302, { location: `/v1/echo?key=${encodeURIComponent(key)}` }, `moved with ${key}`)
    if (url === '/v1/packed') return say(200, { 'content-encoding': 'x-own' }, key)
    if (url === '/v1/wide') return say(200, { 'content-type': 'text/plain' }, `${[...key].join('\0')}\0`)
    if (url === '/v1/long') return say(200, { 'content-type': 'text/plain' }, `${'x'.repeat(999_990)}${key}`)
    if (url === '/v1/broken') {
      response.writeHead(200, { 'content-length': '100000' })
      response.write(key, () => response.destroy())
      return undefined
    }
    return say(404, {}, 'nothing here')
  })
  const port = yield* Effect.acquireRelease(
    Effect.callback<number>(resume => {
      server.listen(0, 'localhost', () => {
        const address = server.address()
        resume(address === null || typeof address === 'string' ? Effect.die('no port') : Effect.succeed(address.port))
      })
    }),
    () =>
      Effect.callback<void>(resume => {
        server.closeAllConnections()
        server.close(() => resume(Effect.void))
      }),
  )

  return { origin: `https://localhost:${String(port)}`, received }
})
