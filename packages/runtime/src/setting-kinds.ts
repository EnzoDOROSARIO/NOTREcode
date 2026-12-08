import { Option, Schema } from 'effect'
import { SettingKind, settingKindKey } from './settings.ts'

/**
 * What a setting's name says its value names, for a tree that checks every config Schema carries the `x-kind` its
 * picker needs (`apps/web/test/setting-kinds.test.ts`): a name that reads like a model id is a model, and one that
 * reads like a credential is a secret, unless its Schema says otherwise. An account is never inferred by name: the
 * word covers ids the panel keeps (what `server.tokens` names), so only a Schema that says `account` is one.
 */

/** The bodies JSON Schema puts inside a declaration (`anyOf`, `allOf`), which carry the keywords of the type they widen. */
const bodies = ['allOf', 'anyOf', 'oneOf'] as const

/** A JSON Schema node as the registry sends it: its keywords by name (`type`, `allOf`, `x-kind`), a JSON value each. */
type JsonSchemaNode = { readonly [key: string]: Schema.Json }

const isObject = (value: Schema.Json | undefined): value is JsonSchemaNode => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The first `x-kind` a JSON Schema node declares, its own or inside one of its `allOf`/`anyOf`/`oneOf` bodies. */
export const declaredKind = (node: Schema.Json | undefined): SettingKind | undefined => {
  if (!isObject(node)) return undefined
  const own = Option.getOrUndefined(Schema.decodeUnknownOption(SettingKind)(node[settingKindKey]))
  if (own !== undefined) return own
  for (const body of bodies) {
    const members = node[body]
    if (!Array.isArray(members)) continue
    for (const member of members) {
      const found = declaredKind(member)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/**
 * The kind a field's name suggests, where its Schema declares none: a model id, a credential, or nothing. A name that
 * counts tokens (`maxOutputTokens`), allows them (`agentSecrets`) or points at a store (`credentialFile`) names no id.
 */
export const inferredKind = (name: string): SettingKind | undefined => {
  if (/(File|Path)$/u.test(name)) return undefined
  if (/model/iu.test(name)) return 'model'
  if (/[tT]okens$/u.test(name) || /^(agent|allow|enable)[A-Z]?.*(Secrets?|Tokens?|Keys?)$/u.test(name)) return undefined
  return /(apiKey|token|secret|credential)/iu.test(name) ? 'secret' : undefined
}
