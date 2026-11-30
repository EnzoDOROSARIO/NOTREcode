/**
 * A language server that prepares a rename before performing it: `initialize` advertises
 * `renameProvider: { prepareProvider: true }`, `textDocument/prepareRename` answers the identifier under the caret with
 * its range and placeholder (or null), and `textDocument/rename` answers only when it is asked at the identifier's first
 * character, so a client that reuses the caret instead of the prepared range gets no edit. Env switches:
 * `PREPARE_MODE` — `range` (default) prepares and renames, `null` prepares and answers null, `none` advertises a bare
 * `renameProvider: true` — and `PREPARE_LOG`, which appends every method the server receives, one per line.
 */
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

const mode = process.env.PREPARE_MODE ?? 'range'
const logPath = process.env.PREPARE_LOG

/**
 * FileSystem effects under the platform layer, so the fixture needs no `node:fs`: it borrows the same service the
 * client it tests uses.
 */
const runFs = effect =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return yield* effect(fs)
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )
const log = method => (logPath === undefined ? Promise.resolve() : runFs(fs => fs.writeFileString(logPath, method + '\n', { flag: 'a' })).catch(() => {}))

/** Every open document, by uri: a rename answer covers the text the client last sent. */
const docs = new Map()

const send = message => {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]))
}
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const positionOf = (text, offset) => {
  const before = text.slice(0, offset)
  return { line: before.split('\n').length - 1, character: offset - (before.lastIndexOf('\n') + 1) }
}
/** The identifier under a UTF-16 character of one line: its text and its range, as prepare and rename both need it. */
const identifierAt = (text, line, character) => {
  const lineText = text.split('\n')[line] ?? ''
  for (const match of lineText.matchAll(/[A-Za-z_$][\w$]*/gu)) {
    const start = match.index ?? 0
    if (start <= character && character < start + match[0].length)
      return { word: match[0], range: { start: { line, character: start }, end: { line, character: start + match[0].length } } }
  }
  return undefined
}
const textOf = message => docs.get(message.params.textDocument.uri)
const prepareRename = message => {
  const text = textOf(message)
  if (text === undefined) return respond(message.id, null)
  const found = identifierAt(text, message.params.position.line, message.params.position.character)
  if (found === undefined || mode === 'null') return respond(message.id, null)
  return respond(message.id, { range: found.range, placeholder: found.word })
}
/** Answers only at the identifier's first character: the position proves the client used the prepared range. */
const rename = message => {
  const text = textOf(message)
  if (text === undefined) return respond(message.id, null)
  const found = identifierAt(text, message.params.position.line, message.params.position.character)
  if (found === undefined) return respond(message.id, null)
  const atStart = message.params.position.line === found.range.start.line && message.params.position.character === found.range.start.character
  if (!atStart) return respond(message.id, null)
  const uri = message.params.textDocument.uri
  const edits = [...text.matchAll(new RegExp(`(?<![\\w$])${escapePattern(found.word)}(?![\\w$])`, 'gu'))].map(match => {
    const offset = match.index ?? 0
    return { range: { start: positionOf(text, offset), end: positionOf(text, offset + found.word.length) }, newText: message.params.newName }
  })
  return respond(message.id, { changes: { [uri]: edits } })
}
const handle = async message => {
  if (message.method !== undefined) await log(message.method)
  switch (message.method) {
    case 'initialize': {
      const capabilities = {
        textDocumentSync: 1,
        renameProvider: mode === 'none' ? true : { prepareProvider: true },
      }
      return respond(message.id, { capabilities })
    }
    case 'initialized':
      return
    case 'shutdown':
      return respond(message.id, null)
    case 'exit':
      process.exit(0)
    case 'textDocument/didOpen':
    case 'textDocument/didChange': {
      const doc = message.params.textDocument
      const text = message.method === 'textDocument/didOpen' ? doc.text : (message.params.contentChanges[0]?.text ?? '')
      docs.set(doc.uri, text)
      return
    }
    case 'textDocument/prepareRename':
      return prepareRename(message)
    case 'textDocument/rename':
      return rename(message)
    default:
      return
  }
}
/** Messages run one at a time: a rename must not interleave with the didOpen that precedes it. */
let chain = Promise.resolve()
const enqueue = message => {
  chain = chain.then(() => handle(message)).catch(() => {})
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
    let message
    try {
      message = JSON.parse(body)
    } catch {
      // one lost frame
      continue
    }
    enqueue(message)
  }
})
