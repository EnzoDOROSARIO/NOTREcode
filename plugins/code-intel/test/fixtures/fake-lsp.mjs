/**
 * A language server that speaks just enough LSP: initialize, document sync, publishDiagnostics derived from the text
 * (`BOOM` is an error, `warn` a warning) and workspace/symbol. Env switches: `FAKE_LSP_SILENT` never publishes,
 * `FAKE_LSP_PULL` advertises pull diagnostics instead of publishing, `FAKE_LSP_NO_INIT` never answers initialize,
 * `FAKE_LSP_COUNT_FILE` records starts, `FAKE_LSP_PID_FILE` records the pid.
 */
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

const silent = process.env.FAKE_LSP_SILENT === '1'
const pull = process.env.FAKE_LSP_PULL === '1'
const noInit = process.env.FAKE_LSP_NO_INIT === '1'
await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (process.env.FAKE_LSP_PID_FILE) yield* fs.writeFileString(process.env.FAKE_LSP_PID_FILE, String(process.pid))
    if (process.env.FAKE_LSP_COUNT_FILE) yield* fs.writeFileString(process.env.FAKE_LSP_COUNT_FILE, 'start\n', { flag: 'a' })
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)

const docs = new Map()

let rootUri = 'file:///workspace'
const send = message => {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]))
}
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const diagnosticsFor = text =>
  text.split('\n').flatMap((line, index) => {
    const found = []
    if (line.includes('BOOM'))
      found.push({
        range: { start: { line: index, character: 0 }, end: { line: index, character: 4 } },
        severity: 1,
        message: 'boom here',
        source: 'fake',
      })
    if (line.includes('warn'))
      found.push({
        range: { start: { line: index, character: 2 }, end: { line: index, character: 6 } },
        severity: 2,
        message: 'warning here',
      })
    return found
  })
const publish = (uri, version, text) => {
  if (silent) return
  send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, version, diagnostics: diagnosticsFor(text) } })
}
const joinRoot = suffix => rootUri.replace(/\/$/u, '') + suffix
const handle = message => {
  switch (message.method) {
    case 'initialize': {
      if (noInit) return
      rootUri = message.params.rootUri ?? rootUri
      const capabilities = { textDocumentSync: 1, workspaceSymbolProvider: true }
      if (pull) capabilities.diagnosticProvider = { identifier: 'fake', interFileDependencies: false, workspaceDiagnostics: false }
      return respond(message.id, { capabilities })
    }
    case 'initialized':
      return
    case 'shutdown':
      return respond(message.id, null)
    case 'exit':
      process.exit(0)
    case 'textDocument/didOpen': {
      const doc = message.params.textDocument
      docs.set(doc.uri, doc.text)
      publish(doc.uri, doc.version, doc.text)
      return
    }
    case 'textDocument/didChange': {
      const doc = message.params.textDocument
      const text = message.params.contentChanges[0]?.text ?? ''
      docs.set(doc.uri, text)
      publish(doc.uri, doc.version, text)
      return
    }
    case 'textDocument/diagnostic':
      return respond(message.id, { kind: 'full', items: diagnosticsFor(docs.get(message.params.textDocument.uri) ?? '') })
    case 'workspace/symbol':
      return respond(message.id, [
        {
          name: 'greet',
          kind: 12,
          location: { uri: joinRoot('/src/a.ts'), range: { start: { line: 4, character: 2 }, end: { line: 4, character: 7 } } },
          containerName: 'mod',
        },
        {
          name: 'Far',
          kind: 5,
          location: { uri: 'file:///somewhere/else.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
        },
        {
          name: 'main',
          kind: 12,
          location: { uri: joinRoot('/src/a.ts'), range: { start: { line: 9, character: 0 }, end: { line: 9, character: 4 } } },
        },
      ])
    case 'test/delayed': {
      const { delay, value } = message.params
      setTimeout(() => respond(message.id, { delay, value }), delay)
      return
    }
    case 'test/echo':
      return respond(message.id, { params: message.params })
    default:
      return
  }
}
let buffer = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const headerEnd = buffer.indexOf('\r\n\r\n')
    if (headerEnd === -1) return
    const header = buffer.subarray(0, headerEnd).toString('utf8')
    const match = /Content-Length:\s*(\d+)/iu.exec(header)
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4)
      continue
    }
    const length = Number(match[1])
    const start = headerEnd + 4
    if (buffer.length < start + length) return
    const body = buffer.subarray(start, start + length).toString('utf8')
    buffer = buffer.subarray(start + length)
    try {
      handle(JSON.parse(body))
    } catch {
      // one lost frame
    }
  }
})
