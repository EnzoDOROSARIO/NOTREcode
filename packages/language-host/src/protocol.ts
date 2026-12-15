import { bands, strengths } from '@notrecode/kernel/contribution'
import { Schema } from 'effect'

/** A JSON object: what a JSON Schema document, an input or an output is on the wire. */
const JsonObject = Schema.Record(Schema.String, Schema.Json)

/** How an operation the plugin defines is offered: a tool on every channel, or internal with the reason. */
export const ExposeSpec = Schema.Union([
  Schema.Struct({
    title: Schema.optionalKey(Schema.String),
    readOnly: Schema.optionalKey(Schema.Boolean),
    destructive: Schema.optionalKey(Schema.Boolean),
  }),
  /** Why it is not offered as a tool: a seam another operation drives, a test probe, … (12 characters or more). */
  Schema.Struct({ internal: Schema.String.check(Schema.isMinLength(12)) }),
])
export type ExposeSpec = typeof ExposeSpec.Type

/**
 * An operation the plugin defines, described by JSON Schema draft 2020-12 documents. The host rebuilds an Effect Schema
 * from each (`SchemaRepresentation.fromJsonSchemaDocument`), so the kernel validates every crossing, and the CLI, MCP and
 * the palette describe the operation from the same documents.
 */
export const OperationSpec = Schema.Struct({
  id: Schema.NonEmptyString,
  kind: Schema.Literals(['query', 'mutation']),
  description: Schema.NonEmptyString,
  version: Schema.optionalKey(Schema.String),
  input: JsonObject,
  output: JsonObject,
  /** The operation's typed error. Without it every failure the plugin reports is a defect. */
  error: Schema.optionalKey(JsonObject),
  expose: Schema.optionalKey(ExposeSpec),
})
export type OperationSpec = typeof OperationSpec.Type

/** Phases a foreign-language plugin can serve; `around` would need a `next` crossing back mid-call and is refused. */
const LanguagePhase = Schema.Literals(['admit', 'prepare', 'impl', 'finalize', 'observe'])
type LanguagePhase = typeof LanguagePhase.Type

export const ContributionSpec = Schema.Struct({
  /** Unique in the plugin. A WASM plugin exports a function by this name. */
  name: Schema.NonEmptyString,
  operation: Schema.NonEmptyString,
  phase: LanguagePhase,
  band: Schema.optionalKey(Schema.Literals(bands)),
  before: Schema.optionalKey(Schema.Array(Schema.String)),
  after: Schema.optionalKey(Schema.Array(Schema.String)),
  strength: Schema.optionalKey(Schema.Literals(strengths)),
  overrides: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ContributionSpec = typeof ContributionSpec.Type

export const protocolVersion = 1

/** What a plugin says about itself when it starts: the same document over stdio, from a WASM export or a Lua table. */
export const Hello = Schema.Struct({
  protocol: Schema.Literal(protocolVersion),
  plugin: Schema.Struct({ id: Schema.NonEmptyString, version: Schema.NonEmptyString }),
  operations: Schema.Array(OperationSpec),
  contributions: Schema.Array(ContributionSpec),
})
export type Hello = typeof Hello.Type

/** The invocation a plugin sees: who calls, and the id that correlates the call across processes. */
export const InvocationInfo = Schema.Struct({
  participant: Schema.Struct({ id: Schema.String, kind: Schema.String }),
  correlationId: Schema.String,
})
export type InvocationInfo = typeof InvocationInfo.Type

/**
 * Host → plugin, one JSON object per line. `payload` is the operation input for `admit`/`prepare`/`impl`,
 * `{ input, output }` for `finalize` and the observe event for `observe`.
 */
export const HostFrame = Schema.Union([
  Schema.Struct({ t: Schema.Literal('invoke'), id: Schema.Int, contribution: Schema.String, payload: Schema.Json, invocation: InvocationInfo }),
  Schema.Struct({ t: Schema.Literal('reply'), id: Schema.Int, ok: Schema.Json }),
  Schema.Struct({ t: Schema.Literal('reply'), id: Schema.Int, error: Schema.Json }),
  Schema.Struct({ t: Schema.Literal('cancel'), id: Schema.Int }),
])
export type HostFrame = typeof HostFrame.Type

/** Plugin → host. `error` is the operation's typed error (encoded); `fault` is a bug, reported with a recovery hint. */
export const PluginFrame = Schema.Union([
  Schema.Struct({ t: Schema.Literal('hello'), ...Hello.fields }),
  Schema.Struct({ t: Schema.Literal('result'), id: Schema.Int, value: Schema.Json }),
  Schema.Struct({ t: Schema.Literal('error'), id: Schema.Int, error: Schema.Json }),
  Schema.Struct({ t: Schema.Literal('fault'), id: Schema.Int, message: Schema.String, hint: Schema.optionalKey(Schema.String) }),
  /** A kernel callback; `run` names the invoke it belongs to, so it runs as the same caller. */
  Schema.Struct({ t: Schema.Literal('call'), id: Schema.Int, run: Schema.optionalKey(Schema.Int), operation: Schema.String, input: Schema.Json }),
  Schema.Struct({ t: Schema.Literal('log'), level: Schema.Literals(['debug', 'info', 'warning', 'error']), message: Schema.String }),
])
export type PluginFrame = typeof PluginFrame.Type

export const decodePluginFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginFrame))
export const encodeHostFrame = Schema.encodeSync(Schema.fromJsonString(HostFrame))
export const decodeHello = Schema.decodeUnknownEffect(Hello)

/** How one call into the plugin ended, whatever the transport. */
export type CallExit =
  | { readonly _tag: 'Success'; readonly value: Schema.Json }
  | { readonly _tag: 'Failure'; readonly error: Schema.Json }
  | { readonly _tag: 'Fault'; readonly message: string; readonly hint?: string }

/** What a kernel callback answers: `{ ok }` or `{ error }` (encoded, with a `hint` when the kernel refused). */
export type CallbackReply = { readonly ok: Schema.Json } | { readonly error: Schema.Json }

/** What the user granted a foreign-language plugin. Same shape and meaning as an isolated plugin's grant. */
export const LanguageGrant = Schema.Struct({
  read: Schema.Array(Schema.String),
  write: Schema.Array(Schema.String),
  childProcess: Schema.Boolean,
  net: Schema.Boolean,
  secrets: Schema.Array(Schema.String),
  /** Operation ids or `prefix.*` patterns the plugin may invoke through kernel callbacks. */
  operations: Schema.Array(Schema.String),
})
export type LanguageGrant = typeof LanguageGrant.Type

/**
 * The `polyglot` export of a plugin file: a plugin in another language, and what it may do. `stdio` runs `command`
 * (relative paths resolve against `root`) as a process speaking JSON lines; `wasm` loads an Extism module; `lua` runs a
 * script in a wasmoon VM. Paths are relative to the plugin file's directory.
 */
export const PolyglotSpec = Schema.Struct({
  /** Known before the plugin starts (the host checks ids before any setup); its hello must say the same. */
  id: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  kind: Schema.Literals(['stdio', 'wasm', 'lua']),
  /** The plugin's content directory. */
  root: Schema.String,
  /** `stdio`: the program and its arguments; `wasm`: the `.wasm` file; `lua`: the script. Relative to `root`. */
  entry: Schema.Array(Schema.String),
  grant: LanguageGrant,
})
export type PolyglotSpec = typeof PolyglotSpec.Type
