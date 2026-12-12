import { Option, Schema } from 'effect'
import { kebab } from '@notrecode/runtime-contracts/kebab'

/**
 * How one input property becomes command-line syntax. Derived from the operation's input JSON Schema (the document
 * `tools.list` and `notre ops describe` print), so a plugin's exposed operation gets flags without a CLI edit.
 */
export interface FieldSpec {
  /** Where the value goes in the input object (`['scope', 'operations']`). */
  readonly key: ReadonlyArray<string>
  /** The flag name without dashes: kebab-case segments joined by dots (`scope.max-calls`). */
  readonly flag: string
  /** `json`: anything the flags cannot spell (unions of objects, open values); the flag takes JSON text. */
  readonly type: 'string' | 'integer' | 'number' | 'boolean' | 'choice' | 'json'
  /** Arrays of scalars: the flag repeats (`--tag a --tag b`). */
  readonly repeated: boolean
  readonly choices: ReadonlyArray<string>
  readonly required: boolean
  readonly description: string
  /**
   * `confirm: true` with no default: the destructive opt-in a person gives with `--yes`, never a flag of its own. When it
   * is optional, the call without it answers a preview of what the confirmed call would do.
   */
  readonly confirm: boolean
}

const JsonObject = Schema.Record(Schema.String, Schema.Json)
type JsonObject = typeof JsonObject.Type
/** A record a caller decoded itself (`jsonSchemaOf`): its values are read one by one through `asObject`/`asList`. */
const AnyJsonObject = Schema.Record(Schema.String, Schema.Unknown)
type AnyJsonObject = typeof AnyJsonObject.Type
/** A member of a JSON Schema node: a JSON value, or `undefined` where the key is not there. */
type JsonMember = Schema.Json | undefined
const asObject = (value: unknown): JsonObject | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(JsonObject)(value))
const StringList = Schema.Array(Schema.String)
const JsonList = Schema.Array(Schema.Json)
const asStrings = (value: unknown): ReadonlyArray<string> => Option.getOrElse(Schema.decodeUnknownOption(StringList)(value), () => [])
const asList = (value: unknown): ReadonlyArray<Schema.Json> => Option.getOrElse(Schema.decodeUnknownOption(JsonList)(value), () => [])
const text = (value: JsonMember): string | undefined => (typeof value === 'string' ? value : undefined)

/** `#/$defs/Name` against the document root; other references stay opaque (their flag takes JSON). */
const resolve = (root: JsonObject, node: JsonObject): JsonObject => {
  const ref = text(node['$ref'])
  if (ref === undefined || !ref.startsWith('#/$defs/')) return node
  const target = asObject(asObject(root['$defs'])?.[ref.slice('#/$defs/'.length)])
  return target === undefined ? node : resolve(root, target)
}

/** `anyOf: [X, {type: null}]` is an optional X on the command line: the flag is simply left out. */
const withoutNull = (root: JsonObject, node: JsonObject): JsonObject => {
  const branches = asList(node['anyOf'] ?? node['oneOf'])
    .flatMap(branch => {
      const object = asObject(branch)
      return object === undefined ? [] : [resolve(root, object)]
    })
    .filter(branch => branch['type'] !== 'null')
  if (branches.length === 1 && branches[0] !== undefined) {
    const description = node['description'] ?? branches[0]['description']
    return description === undefined ? branches[0] : { ...branches[0], description }
  }
  return node
}

type Scalar = Pick<FieldSpec, 'type' | 'choices'>

/** A string enum (or a union of string constants) is a choice; a lone `true` is the confirm opt-in, read by the caller. */
const scalarOf = (root: JsonObject, raw: JsonObject): Scalar | undefined => {
  const node = withoutNull(root, resolve(root, raw))
  const branches = asList(node['anyOf'] ?? node['oneOf']).flatMap(branch => {
    const object = asObject(branch)
    return object === undefined ? [] : [resolve(root, object)]
  })
  if (branches.length > 0) {
    const constants = branches.flatMap(branch => (typeof branch['const'] === 'string' ? [branch['const']] : asStrings(branch['enum'])))
    const allStrings = branches.every(branch => typeof branch['const'] === 'string' || (branch['type'] === 'string' && Array.isArray(branch['enum'])))
    return allStrings && constants.length > 0 ? { type: 'choice', choices: constants } : undefined
  }
  const choices = asStrings(node['enum'])
  if (node['type'] === 'string') return choices.length > 0 ? { type: 'choice', choices } : { type: 'string', choices: [] }
  if (node['type'] === 'integer') return { type: 'integer', choices: [] }
  if (node['type'] === 'number') return { type: 'number', choices: [] }
  if (node['type'] === 'boolean') return { type: 'boolean', choices: [] }
  return undefined
}

/** `1–500`, `≥ 1`, `at least 1 character`: the bounds a flag's help shows next to the description. */
const bounds = (node: JsonObject): string => {
  const minimum = node['minimum']
  const maximum = node['maximum']
  const small = (value: JsonMember) => typeof value === 'number' && Math.abs(value) < 1e9
  if (small(minimum) && small(maximum)) return ` (${String(minimum)}–${String(maximum)})`
  if (small(minimum)) return ` (≥ ${String(minimum)})`
  return ''
}

const describe = (node: JsonObject) => `${text(node['description']) ?? ''}${bounds(node)}`.trim()

/**
 * An array a reader repeats gives one value per flag. A positional takes the words after the command, so it says what it
 * takes and no more: "repeat the flag" is false where there is no flag.
 */
const repeatedDescription = (kind: 'flag' | 'argument', node: JsonObject) =>
  kind === 'argument' ? describe(node) : `${describe(node)} Repeat the flag for each value.`.trim()

const isConfirm = (root: JsonObject, node: JsonObject) => {
  const resolved = resolve(root, node)
  const values = asList(resolved['enum'])
  return resolved['type'] === 'boolean' && values.length === 1 && values[0] === true
}

const fieldsAt = (options: {
  readonly root: JsonObject
  readonly node: JsonObject
  readonly key: ReadonlyArray<string>
  readonly required: boolean
  /** Nested objects become dotted flags this many levels deep; deeper ones take JSON. */
  readonly kind: 'flag' | 'argument'
  readonly depth: number
}): ReadonlyArray<FieldSpec> => {
  const node = withoutNull(options.root, resolve(options.root, options.node))
  const flag = options.key.map(kebab).join('.')
  const base = { key: options.key, flag, required: options.required, confirm: false }
  if (options.key.length === 1 && isConfirm(options.root, node))
    return [{ ...base, type: 'boolean', repeated: false, choices: [], description: 'Set by --yes.', confirm: true }]
  const scalar = scalarOf(options.root, node)
  if (scalar !== undefined) return [{ ...base, ...scalar, repeated: false, description: describe(node) }]
  if (node['type'] === 'array') {
    const items = asObject(node['items'])
    const item = items === undefined ? undefined : scalarOf(options.root, items)
    if (item !== undefined && item.type !== 'boolean' && node['prefixItems'] === undefined)
      return [{ ...base, ...item, repeated: true, description: repeatedDescription(options.kind, node) }]
  }
  const properties = asObject(node['properties'])
  if (node['type'] === 'object' && properties !== undefined && options.depth > 0 && Object.keys(properties).length > 0) {
    const required = new Set(asStrings(node['required']))
    const nested = Object.entries(properties).flatMap(([child, schema]) => {
      const object = asObject(schema)
      return object === undefined
        ? []
        : fieldsAt({
            root: options.root,
            node: object,
            key: [...options.key, child],
            required: options.required && required.has(child),
            depth: options.depth - 1,
            kind: options.kind,
          })
    })
    if (nested.length > 0) return nested
  }
  return [{ ...base, type: 'json', repeated: false, choices: [], description: `${describe(node)} JSON value.`.trim() }]
}

/**
 * Every field an operation's input schema yields, in property order. A non-object input yields none (use `--input`).
 * The document arrives either typed as JSON by a contract or as a record a caller decoded itself (`jsonSchemaOf`), and
 * `asObject` below is the one place that turns it into the node tree this module reads.
 */
export const fieldsOf = (inputSchema: Schema.Json | AnyJsonObject, kind: 'flag' | 'argument' = 'flag'): ReadonlyArray<FieldSpec> => {
  const root = asObject(inputSchema)
  if (root === undefined) return []
  const node = resolve(root, root)
  const properties = asObject(node['properties'])
  if (properties === undefined) return []
  const required = new Set(asStrings(node['required']))
  return Object.entries(properties).flatMap(([name, schema]) => {
    const object = asObject(schema)
    return object === undefined ? [] : fieldsAt({ root, node: object, key: [name], required: required.has(name), kind, depth: 1 })
  })
}
