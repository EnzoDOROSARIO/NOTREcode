import type { Schema } from 'effect'
import type { Condition } from './contracts.ts'

export type Json = typeof Schema.Json.Type
export type JsonObject = { readonly [key: string]: Json }

/** `Array.isArray` does not narrow readonly arrays out of `Json`; this does. */
const isJsonObject = (value: Json | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The value as an object, or `{}` (a cursor or a payload read loosely). */
const objectOf = (value: Json | undefined | null): JsonObject => (value !== undefined && isJsonObject(value) ? value : {})

/** One field of an object value, or null. */
const fieldOf = (value: Json | undefined | null, key: string): Json => objectOf(value)[key] ?? null

/** Reads `a.b.0.c` from a JSON value; `undefined` when a segment is missing. */
const readPath = (value: Json, path: string): Json | undefined =>
  path.split('.').reduce<Json | undefined>((current, segment) => {
    if (current === undefined || current === null || typeof current !== 'object') return undefined
    if (isJsonObject(current)) return Object.hasOwn(current, segment) ? current[segment] : undefined
    const index = Number(segment)
    return Array.isArray(current) && Number.isInteger(index) ? current[index] : undefined
  }, value)

const asText = (value: Json | undefined): string => (value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value))

const whole = /^\{\{\s*([\w.-]+)\s*\}\}$/
const inline = /\{\{\s*([\w.-]+)\s*\}\}/g

/** `{{path}}` in every string of a JSON value; a string that is exactly one placeholder keeps the value's JSON type. */
const render = (template: Json, context: Json): Json => {
  if (typeof template === 'string') {
    const exact = whole.exec(template)
    if (exact !== null) return readPath(context, exact[1] ?? '') ?? null
    return template.replace(inline, (_, path: string) => asText(readPath(context, path)))
  }
  if (Array.isArray(template)) return template.map(item => render(item, context))
  if (template !== null && typeof template === 'object')
    return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, render(value, context)]))
  return template
}

const renderText = (template: string, context: Json): string => {
  const rendered = render(template, context)
  return typeof rendered === 'string' ? rendered : asText(rendered)
}

const sameJson = (left: Json | undefined, right: Json | undefined) => JSON.stringify(left) === JSON.stringify(right)

/** Every condition must hold; a broken regular expression fails the condition rather than the trigger. */
const matchesAll = (conditions: ReadonlyArray<Condition>, event: Json): { readonly ok: boolean; readonly failed: string | null } => {
  for (const condition of conditions) {
    const value = readPath(event, condition.path)
    const present = value !== undefined && value !== null
    if (condition.exists !== undefined && present !== condition.exists)
      return { ok: false, failed: `${condition.path} ${condition.exists ? 'is missing' : 'exists'}` }
    if (condition.equals !== undefined && !sameJson(value, condition.equals))
      return { ok: false, failed: `${condition.path} is ${asText(value) || 'empty'}, not ${asText(condition.equals)}` }
    if (condition.in !== undefined && !condition.in.some(candidate => sameJson(candidate, value)))
      return { ok: false, failed: `${condition.path} is ${asText(value) || 'empty'}, not one of ${condition.in.map(asText).join(', ')}` }
    if (condition.matches !== undefined) {
      const pattern = safeRegExp(condition.matches)
      if (pattern === null || !pattern.test(asText(value))) return { ok: false, failed: `${condition.path} does not match /${condition.matches}/` }
    }
  }
  return { ok: true, failed: null }
}

const safeRegExp = (source: string): RegExp | null => {
  try {
    return new RegExp(source, 'u')
  } catch {
    return null
  }
}

/** Keeps history rows bounded: a JSON value larger than `maxChars` is replaced by a clipped text preview. */
const bounded = (value: Json, maxChars = 4_000): Json => {
  const text = JSON.stringify(value)
  if (text === undefined || text.length <= maxChars) return value
  return { truncated: true, preview: text.slice(0, maxChars) }
}

/** JSON helpers for trigger events: path reads, `{{path}}` templates, `where` conditions, bounded history payloads. */
export const Template = { isJsonObject, objectOf, fieldOf, readPath, render, renderText, matchesAll, safeRegExp, bounded }
