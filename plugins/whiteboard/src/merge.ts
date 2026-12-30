import { Equal, type Schema } from 'effect'

/**
 * Puts one person's change of a shape on top of the value somebody else saved first, by parts, or says that both
 * changed the same part: `undefined`. Plan pages-that-remember, "Which change stays": place, size, angle and points
 * together; the text and its size together; the place in the drawing order; the arrows and labels tied to it, joined by
 * id; every other setting by itself. A shape removed meanwhile stays removed.
 */

type Element = Readonly<Record<string, Schema.Json>>

const parts: ReadonlyArray<ReadonlyArray<string>> = [
  ['x', 'y', 'width', 'height', 'angle', 'points', 'lastCommittedPoint', 'startBinding', 'endBinding'],
  ['text', 'originalText', 'fontSize', 'fontFamily', 'lineHeight', 'autoResize'],
]
/** Kept by Excalidraw to see that a shape changed; the merge sets them itself. */
const bookkeeping = new Set(['version', 'versionNonce', 'updated'])
const grouped = new Map(parts.flatMap(part => part.map(field => [field, part] as const)))

const isElement = (value: Schema.Json | undefined): value is Element => typeof value === 'object' && value !== null && !Array.isArray(value)
const same = (one: Schema.Json | undefined, two: Schema.Json | undefined) => Equal.equals(one, two)
const numberOf = (value: Schema.Json | undefined) => (typeof value === 'number' ? value : 0)

const boundOf = (value: Schema.Json | undefined): ReadonlyArray<{ readonly id: string; readonly element: Element }> =>
  Array.isArray(value) ? value.flatMap(each => (isElement(each) && typeof each['id'] === 'string' ? [{ id: each['id'], element: each }] : [])) : []

/** The arrows and labels tied to a shape: what either side added stays, what either side removed goes. */
const mergeBound = (mine: Schema.Json | undefined, was: Schema.Json | undefined, kept: Schema.Json | undefined): Schema.Json => {
  const before = new Set(boundOf(was).map(each => each.id))
  const mineIds = new Set(boundOf(mine).map(each => each.id))
  const keptIds = new Set(boundOf(kept).map(each => each.id))
  const all = new Map<string, Element>()
  for (const each of [...boundOf(kept), ...boundOf(mine)]) {
    const removed = before.has(each.id) && (!mineIds.has(each.id) || !keptIds.has(each.id))
    if (!removed && !all.has(each.id)) all.set(each.id, each.element)
  }
  return [...all.values()]
}

export const mergeShape = (change: {
  readonly mine: Schema.Json
  readonly was: Schema.Json | undefined
  readonly kept: Schema.Json
}): Schema.Json | undefined => {
  const { mine, was, kept } = change
  if (!isElement(mine) || !isElement(kept)) return undefined
  if (kept['isDeleted'] === true) return undefined
  // A new shape whose id somebody else took meanwhile: nothing to put it on.
  if (!isElement(was)) return undefined

  const result = new Map(Object.entries(kept))
  const seen = new Set<string>()
  for (const field of new Set([...Object.keys(mine), ...Object.keys(was), ...Object.keys(kept)])) {
    if (bookkeeping.has(field) || seen.has(field)) continue
    if (field === 'boundElements') {
      result.set(field, mergeBound(mine[field], was[field], kept[field]))
      continue
    }
    const part = grouped.get(field) ?? [field]
    for (const each of part) seen.add(each)
    const changedHere = part.some(each => !same(mine[each], was[each]))
    if (!changedHere) continue
    const changedThere = part.some(each => !same(kept[each], was[each]))
    if (changedThere) return undefined
    for (const each of part) {
      const value = mine[each]
      if (value === undefined) result.delete(each)
      else result.set(each, value)
    }
  }
  // The editor draws a shape anew only when its version grows.
  result.set('version', Math.max(numberOf(mine['version']), numberOf(kept['version'])) + 1)
  result.set('versionNonce', (numberOf(kept['versionNonce']) * 31 + numberOf(mine['versionNonce']) + 1) % 2_147_483_647)
  result.set('updated', Math.max(numberOf(mine['updated']), numberOf(kept['updated'])))
  return Object.fromEntries(result)
}
