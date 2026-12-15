import { PortablePaths } from '@notrecode/host/paths'
import { Schema } from 'effect'
import type { EnvelopeScope } from './contracts.ts'

const escape = (text: string) => text.replace(/[.+^${}()|[\]\\]/g, '\\$&')

/** `**` crosses `/`, `*` and `?` do not. Anchored at both ends. */
const globToRegExp = (glob: string) => {
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index] ?? ''
    if (char === '*' && glob[index + 1] === '*') {
      index++
      // `**/` also matches nothing, so `src/**/a.ts` covers `src/a.ts`.
      if (glob[index + 1] === '/') {
        index++
        source += '(?:.*/)?'
      } else source += '.*'
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += escape(char)
  }
  return new RegExp(`^${source}$`)
}

/** Commands are one line of text: `*` matches anything, including spaces and slashes. */
const commandToRegExp = (pattern: string) => new RegExp(`^${pattern.split('*').map(escape).join('.*')}$`)

const operationMatches = (pattern: string, operationId: string) =>
  pattern.endsWith('.*') ? operationId.startsWith(pattern.slice(0, -1)) : pattern === '*' || pattern === operationId

/** `!pattern` wins over any positive pattern. */
const operationAllowed = (patterns: ReadonlyArray<string>, operationId: string) =>
  !patterns.some(pattern => pattern.startsWith('!') && operationMatches(pattern.slice(1), operationId)) &&
  patterns.some(pattern => !pattern.startsWith('!') && operationMatches(pattern, operationId))

const pathKeys = new Set(['path', 'paths', 'file', 'files', 'cwd', 'directory', 'target', 'from', 'to'])
const commandKeys = new Set(['command', 'cmd'])

const JsonRecord = Schema.Record(Schema.String, Schema.Json)
const isJsonRecord = Schema.is(JsonRecord)
const isJsonArray = Schema.is(Schema.Array(Schema.Json))
const isString = Schema.is(Schema.String)

/** The strings one field holds: a string, or an array whose string entries count (other entries are neither a path nor a command). */
const stringValues = (value: Schema.Json): ReadonlyArray<string> => (isJsonArray(value) ? value.filter(isString) : isString(value) ? [value] : [])

/** The files a Codex-format patch touches (`*** Add/Update/Delete File:` and `*** Move to:`). */
const patchPaths = (patch: string) =>
  patch.split('\n').flatMap(line => {
    const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line.trim())
    return match?.[1] === undefined ? [] : [match[1].trim()]
  })

/** Path-like and command fields of a call's input, at the top level (where file and shell tools keep them). */
const fieldsOf = (input: Schema.Json) => {
  const paths: Array<string> = []
  const commands: Array<string> = []
  if (!isJsonRecord(input)) return { paths, commands }
  for (const [key, value] of Object.entries(input)) {
    for (const item of stringValues(value)) {
      if (pathKeys.has(key)) paths.push(item)
      if (commandKeys.has(key)) commands.push(item)
      if (key === 'patch') paths.push(...patchPaths(item))
    }
  }
  return { paths, commands }
}

const normalize = (path: string) => path.replace(/^\.\/+/, '').replace(/\/+$/, '')

/** Why a call falls outside the scope, or `undefined` when the scope covers it. */
const outsideScope = (scope: EnvelopeScope, call: { readonly operationId: string; readonly input: Schema.Json }): string | undefined => {
  if (!operationAllowed(scope.operations, call.operationId)) return `${call.operationId} is not in the envelope's operations (${scope.operations.join(', ')})`
  const fields = fieldsOf(call.input)
  if (scope.paths !== undefined) {
    const globs = scope.paths.map(globToRegExp)
    const outside = fields.paths.find(path => {
      const clean = normalize(path)
      return PortablePaths.isAbsolute(clean) || clean.split('/').includes('..') || !globs.some(glob => glob.test(clean))
    })
    if (outside !== undefined) return `path ${outside} is outside the envelope's paths (${scope.paths.join(', ')})`
  }
  if (scope.commands !== undefined) {
    const patterns = scope.commands.map(commandToRegExp)
    const outside = fields.commands.find(command => !patterns.some(pattern => pattern.test(command.trim())))
    if (outside !== undefined) return `command \`${outside}\` is outside the envelope's commands (${scope.commands.join(', ')})`
  }
  return undefined
}

/** Envelope scope matching: operation patterns, path globs and command globs over a call's decoded input. */
export class EnvelopeScopes {
  static readonly outside = outsideScope
  static readonly fields = fieldsOf
  static readonly glob = globToRegExp
  static readonly allows = operationAllowed
}
