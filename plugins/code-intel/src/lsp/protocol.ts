import { Option, Schema } from 'effect'

type Json = typeof Schema.Json.Type

/**
 * LSP base protocol: `Content-Length: N\r\n\r\n<body>`, body is UTF-8 JSON. Framing is independent of the transport so
 * a fragmented stream, several frames per chunk and an oversized body are unit-testable without a server.
 */
export interface FrameParser {
  /** Bytes held back because they do not yet form a whole frame. */
  readonly pending: number
  push(chunk: Uint8Array): ReadonlyArray<Json>
}

const crlfcrlf = new Uint8Array([13, 10, 13, 10])
const decoder = new TextDecoder()
const encoder = new TextEncoder()
const decodeJson = Schema.decodeUnknownOption(Schema.Json)

const headerEndIn = (buffer: Uint8Array): number => {
  for (let index = 0; index + crlfcrlf.length <= buffer.length; index++) {
    if (buffer[index] !== 13) continue
    if (buffer[index + 1] !== 10 || buffer[index + 2] !== 13 || buffer[index + 3] !== 10) continue
    return index
  }
  return -1
}

const contentLengthIn = (header: string): number | undefined => {
  for (const line of header.split('\r\n')) {
    const separator = line.indexOf(':')
    if (separator === -1) continue
    if (line.slice(0, separator).trim().toLowerCase() !== 'content-length') continue
    const length = Number(line.slice(separator + 1).trim())
    return Number.isSafeInteger(length) && length >= 0 ? length : undefined
  }
  return undefined
}

const contentLengthToken = encoder.encode('content-length:')

/** Byte search for the next header start, used to resynchronize after a header that declares no length. */
const nextHeaderStart = (buffer: Uint8Array, from: number): number => {
  for (let index = from; index + contentLengthToken.length <= buffer.length; index++) {
    let matched = true
    for (let offset = 0; offset < contentLengthToken.length; offset++) {
      const byte = buffer[index + offset]
      const expected = contentLengthToken[offset]
      if (byte === undefined || expected === undefined) {
        matched = false
        break
      }
      const lower = byte >= 65 && byte <= 90 ? byte + 32 : byte
      if (lower !== expected) {
        matched = false
        break
      }
    }
    if (matched) return index
  }
  return -1
}

const Position = Schema.Struct({ line: Schema.Int, character: Schema.Int })
type Position = typeof Position.Type

const Range = Schema.Struct({ start: Position, end: Position })
type Range = typeof Range.Type

/** What `textDocument/prepareRename` answered for a caret: the symbol it found, nothing, or a shape this client skips. */
export type PreparedRename =
  | { readonly _tag: 'Nothing' }
  | { readonly _tag: 'Symbol'; readonly range: Range; readonly placeholder: string | undefined }
  | { readonly _tag: 'Unknown' }

/** The prepare-rename answer the specification allows beside a bare range: the symbol's range and its placeholder. */
export const PrepareRenameResult = Schema.Struct({
  range: Range,
  placeholder: Schema.optionalKey(Schema.String),
})
export type PrepareRenameResult = typeof PrepareRenameResult.Type
const decodePreparedRename = Schema.decodeUnknownOption(PrepareRenameResult)
const decodePreparedRange = Schema.decodeUnknownOption(Range)
const decodePrepareProvider = Schema.decodeUnknownOption(Schema.Struct({ prepareProvider: Schema.optionalKey(Schema.Boolean) }))

export const RpcMessage = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Int, message: Schema.String })),
})
export type RpcMessage = typeof RpcMessage.Type

export const LspDiagnostic = Schema.Struct({
  range: Range,
  severity: Schema.optionalKey(Schema.Int),
  code: Schema.optionalKey(Schema.Union([Schema.String, Schema.Int])),
  source: Schema.optionalKey(Schema.String),
  message: Schema.String,
})
export type LspDiagnostic = typeof LspDiagnostic.Type

export const PublishDiagnosticsParams = Schema.Struct({
  uri: Schema.String,
  version: Schema.optionalKey(Schema.Int),
  diagnostics: Schema.Array(LspDiagnostic),
})
export type PublishDiagnosticsParams = typeof PublishDiagnosticsParams.Type

export const WorkspaceSymbolResult = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    kind: Schema.Int,
    location: Schema.Struct({ uri: Schema.String, range: Schema.optionalKey(Range) }),
    containerName: Schema.optionalKey(Schema.String),
  }),
)
export type WorkspaceSymbolResult = typeof WorkspaceSymbolResult.Type

/** The pull-diagnostics answer (`textDocument/diagnostic`): full items, or an unchanged marker. */
export const DocumentDiagnosticReport = Schema.Struct({
  kind: Schema.optionalKey(Schema.String),
  items: Schema.Array(LspDiagnostic),
})
export type DocumentDiagnosticReport = typeof DocumentDiagnosticReport.Type

const severityNames = ['error', 'warning', 'info', 'hint'] as const
export type SeverityName = (typeof severityNames)[number]

/** LSP `DiagnosticSeverity` is 1..4; a missing severity means error, as in the reference client. */
const severityOf = (severity: number | undefined): SeverityName => {
  if (severity === 2) return 'warning'
  if (severity === 3) return 'info'
  if (severity === 4) return 'hint'
  return 'error'
}

/** `processId` is this client's pid: a server that watches its parent exits once the client is gone. */
const initializeParams = (input: { readonly processId: number; readonly rootUri: string; readonly initializationOptions: Json }) => ({
  processId: input.processId,
  clientInfo: { name: 'maocode' },
  rootUri: input.rootUri,
  workspaceFolders: [{ uri: input.rootUri, name: 'workspace' }],
  capabilities: {
    general: { positionEncodings: ['utf-16'] },
    textDocument: {
      synchronization: { dynamicRegistration: false, didSave: false, willSave: false },
      publishDiagnostics: { relatedInformation: false, versionSupport: true },
      diagnostic: { dynamicRegistration: false, relatedDocumentSupport: true },
      // What makes a server answer `textDocument/prepareRename` at all: the request is only sent when it advertises this.
      rename: { dynamicRegistration: false, prepareSupport: true },
      codeAction: {
        dynamicRegistration: false,
        isPreferredSupport: true,
        disabledSupport: true,
        dataSupport: true,
        resolveSupport: { properties: ['edit'] },
        codeActionLiteralSupport: {
          codeActionKind: {
            valueSet: [
              '',
              'quickfix',
              'refactor',
              'refactor.extract',
              'refactor.inline',
              'refactor.rewrite',
              'source',
              'source.organizeImports',
              'source.fixAll',
            ],
          },
        },
      },
    },
    workspace: {
      symbol: { dynamicRegistration: false },
      workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'], failureHandling: 'abort' },
      applyEdit: false,
    },
  },
  initializationOptions: input.initializationOptions,
})

export class LspProtocol {
  static frame(message: Json): Uint8Array {
    const body = encoder.encode(JSON.stringify(message))
    const header = encoder.encode(`Content-Length: ${body.length}\r\n\r\n`)
    const framed = new Uint8Array(header.length + body.length)
    framed.set(header, 0)
    framed.set(body, header.length)
    return framed
  }

  static parser(): FrameParser {
    let buffer = new Uint8Array(0)
    return {
      get pending() {
        return buffer.length
      },
      push(chunk) {
        if (chunk.length > 0) {
          const combined = new Uint8Array(buffer.length + chunk.length)
          combined.set(buffer, 0)
          combined.set(chunk, buffer.length)
          buffer = combined
        }
        const messages: Array<Json> = []
        while (true) {
          const headerEnd = headerEndIn(buffer)
          if (headerEnd === -1) break
          const length = contentLengthIn(decoder.decode(buffer.subarray(0, headerEnd)))
          // A frame without a usable Content-Length cannot be sized: skip to the next header token and resynchronize.
          if (length === undefined) {
            const afterHeader = headerEnd + crlfcrlf.length
            const next = nextHeaderStart(buffer, afterHeader)
            buffer = next === -1 ? new Uint8Array(0) : buffer.subarray(next)
            continue
          }
          const bodyStart = headerEnd + crlfcrlf.length
          if (buffer.length < bodyStart + length) break
          const body = buffer.subarray(bodyStart, bodyStart + length)
          buffer = buffer.subarray(bodyStart + length)
          const text = decoder.decode(body)
          let parsed: unknown
          try {
            parsed = JSON.parse(text)
          } catch {
            // A malformed body is one lost frame, not a reason to kill the session.
            continue
          }
          const decoded = decodeJson(parsed)
          if (Option.isSome(decoded)) messages.push(decoded.value)
        }
        return messages
      },
    }
  }

  static severityOf(severity: number | undefined): SeverityName {
    return severityOf(severity)
  }

  /**
   * Reads a prepare-rename answer: null (nothing is renameable there), the struct carrying its placeholder, or a bare
   * range — the three shapes the specification allows. A shape this client does not know leaves the caret as the
   * position the rename is asked at, so an unusual answer never refuses a rename the server would perform.
   */
  // The answer comes off the wire as JSON the client already parsed; the schemas below are the parser from here on.
  // oxlint-disable-next-line antislop/no-unknown-parameters
  static preparedRename(result: unknown): PreparedRename {
    if (result === null || result === undefined) return { _tag: 'Nothing' }
    const full = decodePreparedRename(result)
    if (Option.isSome(full)) return { _tag: 'Symbol', range: full.value.range, placeholder: full.value.placeholder }
    const bare = decodePreparedRange(result)
    if (Option.isSome(bare)) return { _tag: 'Symbol', range: bare.value, placeholder: undefined }
    return { _tag: 'Unknown' }
  }

  /** Whether the server's `renameProvider` advertises `prepareProvider`: the only case a client may ask it to prepare. */
  static preparesRename(renameProvider: Json | undefined): boolean {
    const decoded = decodePrepareProvider(renameProvider ?? null)
    return Option.isSome(decoded) && decoded.value.prepareProvider === true
  }

  static initializeParams(input: { readonly processId: number; readonly rootUri: string; readonly initializationOptions: Json }) {
    return initializeParams(input)
  }
}
