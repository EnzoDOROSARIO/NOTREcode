import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { type LspClient, makeLspClient } from '../src/lsp/client.ts'
import { WorkspacePaths } from '../src/workspace.ts'

/**
 * `textDocument/didClose` is the frame that releases a document the server was handed the whole text of, and
 * [plans/17](../../../plans/17-verification-debt.md) row L3 found the client never sent it: `didOpen` and `didChange`
 * went out, nothing ever came back in. A server that keeps the text keeps checking a file that is gone.
 *
 * The fake server below records every method it receives and publishes the running list as a diagnostic on
 * `record://methods`, which the client keeps by uri, so a test reads what the server saw from
 * `rawDiagnostics('record://methods')` — also after the client's scope closed and the process is gone. It needs no
 * imports: `Buffer` and `process` are the child's own globals.
 */
const serverSource = `const methods = []
const send = message => {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n'), body]))
}
const record = () =>
  send({
    jsonrpc: '2.0',
    method: 'textDocument/publishDiagnostics',
    params: {
      uri: 'record://methods',
      diagnostics: [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 3, message: methods.join(' ') },
      ],
    },
  })
const handle = message => {
  methods.push(message.method)
  record()
  if (message.id === undefined) {
    if (message.method === 'exit') process.exit(0)
    return
  }
  const result = message.method === 'initialize' ? { capabilities: { textDocumentSync: 1 } } : null
  send({ jsonrpc: '2.0', id: message.id, result })
}
let buffer = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const headerEnd = buffer.indexOf('\\r\\n\\r\\n')
    if (headerEnd === -1) return
    const start = headerEnd + 4
    const match = /Content-Length:\\s*(\\d+)/iu.exec(buffer.subarray(0, headerEnd).toString('utf8'))
    if (!match) {
      buffer = buffer.subarray(start)
      continue
    }
    const length = Number(match[1])
    if (buffer.length < start + length) return
    const body = buffer.subarray(start, start + length).toString('utf8')
    buffer = buffer.subarray(start + length)
    let message
    try {
      message = JSON.parse(body)
    } catch {
      continue
    }
    handle(message)
  }
})
`

/** The methods the fake server reported receiving, in order, from the last record it published. */
const received = (client: LspClient): ReadonlyArray<string> => {
  const recorded = client.rawDiagnostics('record://methods')[0]
  if (recorded === undefined) return []
  const decoded = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }))(recorded)
  return Option.isSome(decoded) ? decoded.value.message.split(' ').filter(method => method !== '') : []
}

/** The document-sync methods alone: the handshake and this file's own barriers say nothing about `didClose`. */
const synced = (client: LspClient) => received(client).filter(method => method.startsWith('textDocument/'))

interface Recording {
  readonly client: LspClient
  /** The uri of a file under the recording server's root. */
  readonly url: (file: string) => Effect.Effect<string>
}

/** A client over the recording server, in the caller's scope: closing that scope is the end of the session. */
const recordingWith = (limits: { readonly openDocumentLimit?: number } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-did-close-' })
    const script = path.join(root, 'recording-server.mjs')
    yield* fs.writeFileString(script, serverSource)
    const client = yield* makeLspClient({
      language: 'typescript',
      root,
      rootUri: yield* WorkspacePaths.uriOf({ path, absolute: root }),
      command: [globalThis.process.execPath, script],
      environment: undefined,
      initializationOptions: null,
      startTimeoutMs: 5_000,
      ...limits,
    })

    return { client, url: file => WorkspacePaths.uriOf({ path, absolute: path.join(root, file) }) } satisfies Recording
  })

const recording = recordingWith()

/** Everything the recording client needs from the platform: the real Node services, as the plugin itself runs on them. */
type Platform = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner

const node = <A, E>(effect: Effect.Effect<A, E, Platform>) => Effect.provide(effect, NodeServices.layer)

const withRecording = <A, E>(use: (started: Recording) => Effect.Effect<A, E>, limits: { readonly openDocumentLimit?: number } = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      return yield* use(yield* recordingWith(limits))
    }),
  ).pipe(node, Effect.orDie)

const open = (client: LspClient, uri: string, text: string) => client.sync({ uri, languageId: 'typescript', text })

/** An echo the server answers only after it handled every frame queued before it, so the record is up to date. */
const barrier = (client: LspClient) => client.request({ method: 'test/echo', params: null, timeoutMs: 2_000 })

describe('didClose releases a document', () => {
  it.live(
    'a deleted file is closed on the server',
    () =>
      withRecording(started =>
        Effect.gen(function* () {
          const uri = yield* started.url('src/a.ts')
          yield* open(started.client, uri, 'const a = 1\n')
          yield* barrier(started.client)
          assert.deepStrictEqual(synced(started.client), ['textDocument/didOpen'])
          yield* started.client.filesChanged([{ uri, type: 3 }])
          yield* barrier(started.client)
          assert.deepStrictEqual(synced(started.client), ['textDocument/didOpen', 'textDocument/didClose'])
        }),
      ),
    10_000,
  )

  it.live(
    'a session that ends closes every document it opened, before the server stops',
    () =>
      Effect.gen(function* () {
        // The client's own finalizer closes these: the scope is closed here, and the map the records land in outlives
        // the process.
        const client = yield* Effect.scoped(
          Effect.gen(function* () {
            const started = yield* recording
            yield* open(started.client, yield* started.url('src/a.ts'), 'const a = 1\n')
            yield* open(started.client, yield* started.url('src/b.ts'), 'const b = 1\n')
            yield* barrier(started.client)

            return started.client
          }),
        ).pipe(node, Effect.orDie)
        assert.deepStrictEqual(synced(client), ['textDocument/didOpen', 'textDocument/didOpen', 'textDocument/didClose', 'textDocument/didClose'])
      }),
    10_000,
  )

  it.live(
    'a session keeps a working set: past its limit, the least recently used document is closed on the server',
    () =>
      withRecording(
        started =>
          Effect.gen(function* () {
            const a = yield* started.url('src/a.ts')
            const b = yield* started.url('src/b.ts')
            const c = yield* started.url('src/c.ts')
            yield* open(started.client, a, 'const a = 1\n')
            yield* open(started.client, b, 'const b = 1\n')
            // The same text again costs the server nothing, but the document was just read: it is the recent one now.
            yield* open(started.client, a, 'const a = 1\n')
            yield* open(started.client, c, 'const c = 1\n')
            yield* barrier(started.client)
            assert.deepStrictEqual(synced(started.client), ['textDocument/didOpen', 'textDocument/didOpen', 'textDocument/didOpen', 'textDocument/didClose'])
            assert.isUndefined(started.client.versionOf(b), 'the least recently used document is the one that left')
            assert.isDefined(started.client.versionOf(a))
            assert.isDefined(started.client.versionOf(c))
          }),
        { openDocumentLimit: 2 },
      ),
    10_000,
  )
})
