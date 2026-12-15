import type { AnyOperation } from '@notrecode/kernel/operation'
import { Result, Schema } from 'effect'

type JsonSchema = typeof Schema.Json.Type

const identifier = /^[A-Za-z_$][\w$]*$/u
const reserved = new Set(
  'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with as implements interface let package private protected public static yield any boolean constructor declare get module require number set string symbol type from of namespace async await'.split(
    ' ',
  ),
)

const isRecord = (value: JsonSchema | undefined): value is { readonly [key: string]: JsonSchema } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const field = (schema: { readonly [key: string]: JsonSchema }, key: string): JsonSchema | undefined => (Object.hasOwn(schema, key) ? schema[key] : undefined)

const listOf = (value: JsonSchema | undefined): ReadonlyArray<JsonSchema> => (Array.isArray(value) ? value : [])

const pascal = (text: string) => {
  const words = text.split(/[^A-Za-z0-9]+/u).filter(word => word.length > 0)
  const joined = words.map(word => word[0]?.toUpperCase() + word.slice(1)).join('')
  if (joined.length === 0) return 'Op'
  return /^\d/u.test(joined) ? `_${joined}` : joined
}

const namespaceName = (text: string) => {
  const cleaned = text.replaceAll(/[^\w$]/gu, '_')
  const safe = /^\d/u.test(cleaned) ? `_${cleaned}` : cleaned
  return reserved.has(safe) ? `${safe}_` : safe
}

const propertyKey = (name: string) => (identifier.test(name) ? name : JSON.stringify(name))

const docComment = (text: string, indent: string) => {
  const lines = text.replaceAll('*/', '*\\/').split('\n')
  if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`
  return `${indent}/**\n${lines.map(line => `${indent} * ${line}`).join('\n')}\n${indent} */\n`
}

const descriptionOf = (schema: JsonSchema) => {
  if (!isRecord(schema)) return undefined
  const description = field(schema, 'description')
  return typeof description === 'string' && description.length > 0 ? description : undefined
}

interface Emitter {
  /** Type name of a `$ref`, emitting its definition once. */
  readonly ref: (pointer: string) => string
}

const parenthesize = (type: string) => (/[|&]/u.test(type) && !/^[[{(]/u.test(type) ? `(${type})` : type)

const union = (types: ReadonlyArray<string>) => {
  const unique = [...new Set(types)]
  if (unique.length === 0) return 'never'
  if (unique.includes('unknown')) return 'unknown'
  return unique.join(' | ')
}

/** TypeScript for one JSON Schema. Unsupported keywords widen to `unknown` rather than lie. */
const typeOf = (schema: JsonSchema | undefined, emitter: Emitter, indent: string): string => {
  if (schema === true || schema === undefined) return 'unknown'
  if (schema === false) return 'never'
  if (!isRecord(schema)) return 'unknown'
  const ref = field(schema, '$ref')
  if (typeof ref === 'string') return emitter.ref(ref)
  if (Object.hasOwn(schema, 'const')) return JSON.stringify(field(schema, 'const'))
  const enumeration = field(schema, 'enum')
  if (Array.isArray(enumeration)) return union(enumeration.map(value => JSON.stringify(value)))
  const anyOf = listOf(field(schema, 'anyOf') ?? field(schema, 'oneOf'))
  if (anyOf.length > 0) return union(anyOf.map(member => typeOf(member, emitter, indent)))
  const allOf = listOf(field(schema, 'allOf'))
  if (allOf.length > 0) return allOf.map(member => parenthesize(typeOf(member, emitter, indent))).join(' & ')
  const type = field(schema, 'type')
  if (Array.isArray(type)) return union(type.map(member => typeOf({ ...schema, type: member }, emitter, indent)))
  switch (type) {
    case 'string':
      return 'string'
    case 'number':
    case 'integer':
      return 'number'
    case 'boolean':
      return 'boolean'
    case 'null':
      return 'null'
    case 'array':
      return arrayOf(schema, emitter, indent)
    case 'object':
      return objectOf(schema, emitter, indent)
  }
  if (Object.hasOwn(schema, 'properties')) return objectOf(schema, emitter, indent)
  return 'unknown'
}

const arrayOf = (schema: { readonly [key: string]: JsonSchema }, emitter: Emitter, indent: string) => {
  const prefix = listOf(field(schema, 'prefixItems'))
  const items = field(schema, 'items')
  if (prefix.length > 0) {
    const head = prefix.map(member => typeOf(member, emitter, indent))
    const rest = items === undefined || items === false ? [] : [`...Array<${typeOf(items, emitter, indent)}>`]
    return `[${[...head, ...rest].join(', ')}]`
  }
  return `Array<${typeOf(items, emitter, indent)}>`
}

const objectOf = (schema: { readonly [key: string]: JsonSchema }, emitter: Emitter, indent: string) => {
  const properties = field(schema, 'properties')
  const required = new Set(listOf(field(schema, 'required')).filter(name => typeof name === 'string'))
  const inner = `${indent}  `
  const members = isRecord(properties)
    ? Object.entries(properties).map(([name, property]) => {
        const description = descriptionOf(property)
        const doc = description === undefined ? '' : docComment(description, inner)
        return `${doc}${inner}${propertyKey(name)}${required.has(name) ? '' : '?'}: ${typeOf(property, emitter, inner)}`
      })
    : []
  // Effect writes `additionalProperties: true` on every struct; only a schema-typed index signature says something.
  const additional = field(schema, 'additionalProperties')
  const patterns = field(schema, 'patternProperties')
  const indexTypes = [...(isRecord(additional) ? [additional] : []), ...(isRecord(patterns) ? Object.values(patterns) : [])]
  if (indexTypes.length > 0) members.push(`${inner}[key: string]: ${union(indexTypes.map(member => typeOf(member, emitter, inner)))}`)
  if (members.length === 0) return isRecord(properties) ? '{}' : '{ [key: string]: unknown }'
  return `{\n${members.join('\n')}\n${indent}}`
}

interface Declarations {
  readonly text: string
  readonly operations: ReadonlyArray<string>
  readonly skipped: ReadonlyArray<{ readonly operationId: string; readonly reason: string }>
}

const JsonDocument = Schema.Struct({ schema: Schema.Json, definitions: Schema.Record(Schema.String, Schema.Json) })
const decodeDocument = Schema.decodeUnknownResult(JsonDocument)

const documentOf = (schema: Schema.Constraint): Result.Result<typeof JsonDocument.Type, string> => {
  try {
    const document = Schema.toJsonSchemaDocument(schema)
    return Result.mapError(decodeDocument({ schema: document.schema, definitions: document.definitions }), error => error.message)
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : String(error))
  }
}

interface OperationTypes {
  readonly operation: AnyOperation
  readonly method: string
  readonly typeName: string
  readonly lines: ReadonlyArray<string>
}

/** One operation's input/output aliases and the definitions they reference, inside its namespace. */
const typesFor = (operation: AnyOperation, method: string, taken: Set<string>) =>
  Result.gen(function* () {
    const input = yield* documentOf(operation.input)
    const output = yield* documentOf(operation.output)

    let typeName = pascal(method)
    while (taken.has(typeName)) typeName = `${typeName}_`
    taken.add(typeName)
    const definitions = { ...input.definitions, ...output.definitions }
    const emitted = new Map<string, string>()
    const lines: Array<string> = []
    const emitter: Emitter = {
      ref: pointer => {
        const name = pointer.replace(/^#\/(?:\$defs|definitions)\//u, '')
        const known = emitted.get(name)
        if (known !== undefined) return known
        const alias = `${typeName}_${pascal(name)}`
        emitted.set(name, alias)
        const definition = Object.hasOwn(definitions, name) ? definitions[name] : undefined
        lines.push(`    type ${alias} = ${typeOf(definition, emitter, '    ')}`)
        return alias
      },
    }
    const inputType = typeOf(input.schema, emitter, '    ')
    const outputType = typeOf(output.schema, emitter, '    ')
    lines.unshift(`    type ${typeName}Input = ${inputType}`, `    type ${typeName}Output = ${outputType}`)
    const types: OperationTypes = { operation, method, typeName, lines }
    return types
  })

/**
 * TypeScript declarations of `api` for the given operations: one namespace per id prefix (`fs.read` → `api.fs.read`),
 * input and output types generated from the operations' encoded JSON Schemas, each method documented with the
 * operation's description. Streaming operations and schemas without a JSON Schema form are skipped with a reason.
 */
export const declarationsFor = (operations: ReadonlyArray<AnyOperation>): Declarations => {
  const skipped: Array<{ operationId: string; reason: string }> = []
  const namespaces = new Map<string, Array<OperationTypes>>()
  const taken = new Map<string, Set<string>>()
  for (const operation of [...operations].sort((left, right) => left.id.localeCompare(right.id))) {
    if (operation.kind === 'stream' || operation.kind === 'subscription') {
      skipped.push({ operationId: operation.id, reason: `a ${operation.kind} cannot be awaited once; codemode.run calls queries and mutations` })
      continue
    }
    const dot = operation.id.indexOf('.')
    const namespace = dot < 0 ? operation.id : operation.id.slice(0, dot)
    const method = dot < 0 ? 'call' : operation.id.slice(dot + 1)
    const names = taken.get(namespace) ?? new Set<string>()
    taken.set(namespace, names)
    const types = typesFor(operation, method, names)
    if (Result.isFailure(types)) {
      skipped.push({ operationId: operation.id, reason: `its schema has no JSON Schema form: ${types.failure}` })
      continue
    }
    namespaces.set(namespace, [...(namespaces.get(namespace) ?? []), types.success])
  }

  const blocks: Array<string> = []
  const members: Array<string> = []
  for (const [namespace, entries] of namespaces) {
    const space = namespaceName(namespace)
    const methods = entries.map(entry => {
      const doc = entry.operation.description === undefined ? '' : docComment(entry.operation.description, '      ')
      const name = identifier.test(entry.method) ? entry.method : JSON.stringify(entry.method)
      return `${doc}      ${name}(input: ${entry.typeName}Input): Promise<${entry.typeName}Output>`
    })
    blocks.push([`  namespace ${space} {`, ...entries.flatMap(entry => entry.lines), `    interface Api {`, ...methods, '    }', '  }'].join('\n'))
    members.push(`  readonly ${propertyKey(namespace)}: Operations.${space}.Api`)
  }

  const text = [
    '/** A failed operation call. Uncaught, it ends the program with this error. */',
    'declare class OperationError extends Error {',
    '  /** The error tag, e.g. `FileNotFound`, `OperationDenied`, `InvalidInput`. */',
    '  readonly tag: string',
    '  readonly operationId: string',
    '  /** The encoded error, with its `hint` when the operation gives one. */',
    '  readonly data: unknown',
    '}',
    '',
    '/** Output kept for the caller, bounded; prefer returning a value. */',
    'declare const console: {',
    '  log(...values: Array<unknown>): void',
    '  info(...values: Array<unknown>): void',
    '  warn(...values: Array<unknown>): void',
    '  error(...values: Array<unknown>): void',
    '  debug(...values: Array<unknown>): void',
    '}',
    '',
    'declare namespace Operations {',
    blocks.join('\n\n'),
    '}',
    '',
    '/** Every operation you may call, one namespace per operation id prefix. */',
    `declare const api: {\n${members.join('\n')}\n}`,
    '',
  ].join('\n')
  return { text, operations: [...namespaces.values()].flatMap(entries => entries.map(entry => entry.operation.id)), skipped }
}

/**
 * Declarations per operation set and kernel generation: the prompt is rebuilt every step and `codemode.api` answers once per
 * caller step, while the types only change when the operation set or the generation does.
 */
export const declarationsCache = () => {
  const entries = new Map<string, Declarations>()
  return (generation: number, operations: ReadonlyArray<AnyOperation>) => {
    const key = `${generation}:${operations.map(operation => operation.id).join(',')}`
    const cached = entries.get(key)
    if (cached !== undefined) return cached
    if (entries.size >= 32) entries.clear()
    const fresh = declarationsFor(operations)
    entries.set(key, fresh)
    return fresh
  }
}
