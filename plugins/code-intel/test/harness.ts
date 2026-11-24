import { NodeServices } from '@effect/platform-node'
import { type Invocation, type KernelShape, makeKernel } from '@maocode/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { type CodeIntelSettings, codeIntelPlugin } from '../src/index.ts'

/** A formatter that trims trailing whitespace and ends the file with one newline; failure and sleep come from env. */
export const formatterSource = `import { readFileSync, writeFileSync } from 'node:fs'
const file = process.argv[2]
if (!file) {
  process.stderr.write('no file argument\\n')
  process.exit(2)
}
const sleep = Number(process.env.TINY_FORMAT_SLEEP_MS ?? '0')
if (sleep > 0) await new Promise(resolve => setTimeout(resolve, sleep))
if (process.env.TINY_FORMAT_FAIL === '1') {
  process.stderr.write('tiny formatter refused this file\\n')
  process.exit(3)
}
const text = readFileSync(file, 'utf8')
writeFileSync(file, text.replace(/[ \\t]+$/gmu, '').replace(/\\n*$/u, '\\n'))
`

/**
 * A language server that speaks just enough LSP: initialize, document sync, publishDiagnostics derived from the text
 * (`BOOM` is an error, `warn` a warning) and workspace/symbol. Env switches: `FAKE_LSP_SILENT` never publishes,
 * `FAKE_LSP_PULL` advertises pull diagnostics instead of publishing, `FAKE_LSP_NO_INIT` never answers initialize,
 * `FAKE_LSP_COUNT_FILE` records starts, `FAKE_LSP_PID_FILE` records the pid.
 */
export const fakeLspSource = `import { appendFileSync, writeFileSync } from 'node:fs'
const silent = process.env.FAKE_LSP_SILENT === '1'
const pull = process.env.FAKE_LSP_PULL === '1'
const noInit = process.env.FAKE_LSP_NO_INIT === '1'
if (process.env.FAKE_LSP_PID_FILE) writeFileSync(process.env.FAKE_LSP_PID_FILE, String(process.pid))
if (process.env.FAKE_LSP_COUNT_FILE) appendFileSync(process.env.FAKE_LSP_COUNT_FILE, 'start\\n')

const docs = new Map()

let rootUri = 'file:///workspace'
const send = message => {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n'), body]))
}
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const diagnosticsFor = text =>
  text.split('\\n').flatMap((line, index) => {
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
const joinRoot = suffix => rootUri.replace(/\\/$/u, '') + suffix
const handle = message => {
  switch (message.method) {
    case 'initialize':
      if (noInit) return
      rootUri = message.params.rootUri ?? rootUri
      return respond(message.id, {
        capabilities: {
          textDocumentSync: 1,
          workspaceSymbolProvider: true,
          ...(pull ? { diagnosticProvider: { identifier: 'fake', interFileDependencies: false, workspaceDiagnostics: false } } : {}),
        },
      })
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
    const headerEnd = buffer.indexOf('\\r\\n\\r\\n')
    if (headerEnd === -1) return
    const header = buffer.subarray(0, headerEnd).toString('utf8')
    const match = /Content-Length:\\s*(\\d+)/iu.exec(header)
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
`

export const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'alice' }

export interface TestWorkspace {
  readonly kernel: KernelShape
  readonly root: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly formatter: string
  readonly lsp: string
  readonly execPath: string
}

export interface ScriptPaths {
  readonly root: string
  readonly formatter: string
  readonly lsp: string
  readonly execPath: string
}

export type CodeIntelOption = CodeIntelSettings | ((paths: ScriptPaths) => CodeIntelSettings)

export interface TestWorkspaceOptions {
  readonly files?: Readonly<Record<string, string>>
  readonly codeIntel?: CodeIntelOption
  /** A code-intel-only kernel: no tools-core, so a stray edit fails instead of hiding a wiring bug. */
  readonly tools?: boolean
}

/**
 * A kernel with tools-core and code-intel over a fresh temporary workspace, plus the tiny formatter and fake LSP
 * scripts inside it. The kernel lives in the test scope, so closing the test closes language servers.
 */
export const testWorkspace = (options: TestWorkspaceOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-' })
    const formatter = path.join(root, 'tiny-formatter.mjs')
    const lsp = path.join(root, 'fake-lsp.mjs')
    yield* fs.writeFileString(formatter, formatterSource)
    yield* fs.writeFileString(lsp, fakeLspSource)
    const execPath = globalThis.process.execPath
    const settings = typeof options.codeIntel === 'function' ? options.codeIntel({ root, formatter, lsp, execPath }) : (options.codeIntel ?? {})
    yield* Effect.forEach(
      Object.entries(options.files ?? {}),
      ([file, content]) =>
        Effect.andThen(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), fs.writeFileString(path.join(root, file), content)),
      { concurrency: 'unbounded', discard: true },
    )
    const plugins = options.tools === false ? [codeIntelPlugin(settings)] : [toolsCorePlugin(), codeIntelPlugin(settings)]
    const services = yield* Layer.build(Layer.merge(Workspace.layer(root), ShellJobs.layer))
    const kernel = yield* makeKernel(plugins).pipe(Effect.provide(services))
    return { kernel, root, fs, path, formatter, lsp, execPath } satisfies TestWorkspace
  }).pipe(Effect.provide(NodeServices.layer))
