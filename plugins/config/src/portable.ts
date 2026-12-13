import { Effect, Record, Result, Schema } from 'effect'
import { Base64Url } from 'effect/encoding'
import { ConfigExport, ConfigImportInvalid, configExportFormat, configExportVersion } from './contracts.ts'

/** Share strings start with the document version, so a future format can be told apart before it is decoded. */
const sharePrefix = `notre${configExportVersion}.`

const bytesOf = (stream: ReadableStream<Uint8Array>) =>
  Effect.promise(() => new Response(stream).arrayBuffer()).pipe(Effect.map(buffer => new Uint8Array(buffer)))

const sourceOf = (bytes: Uint8Array) => new Blob([new Uint8Array(bytes)]).stream()

/** `CompressionStream` is a web platform API: the same code compresses on Node, Bun, workerd and in the browser. */
const gzip = (bytes: Uint8Array) => bytesOf(sourceOf(bytes).pipeThrough(new CompressionStream('gzip')))

const gunzip = (bytes: Uint8Array) =>
  Effect.tryPromise({
    try: () => new Response(sourceOf(bytes).pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
    catch: cause => importInvalid(`the share string is not a gzip document: ${cause instanceof Error ? cause.message : String(cause)}`),
  }).pipe(Effect.map(buffer => new Uint8Array(buffer)))

const importInvalid = (problem: string) =>
  new ConfigImportInvalid({
    message: problem,
    hint: 'Pass the JSON `notre config export` printed, or its whole `notre1.` share string; re-export it if it was cut.',
  })

/** `<prefix><base64url(gzip(json))>`: one line to paste into a chat or an issue. */
const pack = (prefix: string, document: Schema.Json) =>
  Effect.map(gzip(new TextEncoder().encode(JSON.stringify(document))), compressed => `${prefix}${Base64Url.encode(compressed)}`)

/** The JSON inside a `pack` string, before any Schema: the caller decodes it against its own format. */
const unpack = Effect.fn('config unpack')(function* (prefix: string, share: string) {
  const trimmed = share.trim()
  if (!trimmed.startsWith(prefix)) return yield* importInvalid(`a share string starts with ${prefix}`)
  const compressed = Base64Url.decode(trimmed.slice(prefix.length))
  if (Result.isFailure(compressed)) return yield* importInvalid('the share string is not base64url')
  const text = new TextDecoder().decode(yield* gunzip(compressed.success))
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(text).pipe(
    Effect.mapError(() => importInvalid('the share string holds no JSON')),
  )
})

const encodeShare = (document: ConfigExport) => pack(sharePrefix, document)

const decodeExport = Schema.decodeUnknownEffect(ConfigExport)

/** A document as JSON, from a file, stdin or the `document` input: checked against the versioned format once, here. */
// oxlint-disable-next-line antislop/no-unknown-parameters -- the decoder entry: a file, stdin or the `document` input arrives as any JSON
const decodeDocument = Effect.fn('document decode')(function* (input: unknown) {
  if (
    typeof input === 'object' &&
    input !== null &&
    'format' in input &&
    input.format === configExportFormat &&
    'version' in input &&
    input.version !== configExportVersion
  )
    return yield* new ConfigImportInvalid({
      message: `this document is ${configExportFormat} version ${String(input.version)}; this installation reads version ${configExportVersion}`,
      hint: 'Upgrade NOTREcode on this side, or export again from the other side with a matching version.',
    })
  return yield* decodeExport(input).pipe(Effect.mapError(error => importInvalid(`not a ${configExportFormat} document: ${error.message}`)))
})

const decodeShare = (share: string) => Effect.flatMap(unpack(sharePrefix, share), decodeDocument)

const secretReference = /^secret:[A-Za-z0-9_]+$/
const secretReferenceInside = /secret:([A-Za-z0-9_]+)/g
const environmentName = /^[A-Z][A-Z0-9_]*$/

/** Shapes of a credential pasted where a reference belongs: provider key prefixes, JWTs, long opaque strings. */
const credentialShape = /^(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|glpat-|eyJ[A-Za-z0-9_-]{8,}\.)|^[A-Za-z0-9+/_=-]{40,}$/

/** Field names that hold credentials. Their string values must be `secret:ALIAS` references. */
const credentialField = /(token|secret|password|passwd|apikey|api_key|credential|private_?key)$/i

/**
 * Replaces anything that looks like a credential with a `secret:` placeholder and reports where. Config files only hold
 * references by Schema, so this is the fail-closed backstop for a value that slipped through (an untyped plugin config).
 */
const isJsonObject = (value: Schema.Json): value is Schema.JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

const redactSecrets = (value: Schema.Json, at: string, redacted: Array<string>, field = ''): Schema.Json => {
  if (typeof value === 'string') {
    // An environment variable name (`secrets.CLI_TOKEN: "MY_TOKEN_VAR"`) names where a secret lives; it is not one.
    if (secretReference.test(value) || environmentName.test(value)) return value
    if (credentialShape.test(value) || (field !== '' && credentialField.test(field))) {
      redacted.push(at)
      return `secret:REDACTED_${(field === '' ? 'VALUE' : field).replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item, index) => redactSecrets(item, `${at}[${index}]`, redacted, field))
  if (isJsonObject(value)) return Record.map(value, (item, key) => redactSecrets(item, `${at}.${key}`, redacted, key))
  return value
}

/** Every `secret:ALIAS` alias a value references, sorted and unique. */
const secretAliases = (values: ReadonlyArray<Schema.Json>): ReadonlyArray<string> =>
  [...new Set(values.flatMap(value => [...JSON.stringify(value).matchAll(secretReferenceInside)].map(match => match[1] ?? '')))]
    .filter(alias => alias !== '')
    .sort()

/** The shareable forms of an export: the versioned JSON document and its `notre1.` string. */
export class ConfigShare {
  static readonly prefix = sharePrefix
  static readonly encode = encodeShare
  static readonly decode = decodeShare
  static readonly decodeDocument = decodeDocument
  static readonly pack = pack
  static readonly unpack = unpack
}

/** Secrets leave an installation only as `secret:ALIAS` references. */
export class SecretReferences {
  static readonly redact = redactSecrets
  static readonly aliases = secretAliases
}
