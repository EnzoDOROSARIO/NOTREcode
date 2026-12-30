import { Coerce } from './coerce.ts'
import type { Value } from './types.ts'

const { isAction, isBinding, isComponent, isList, isOptions, isRecord, text } = Coerce

/** The field types whose value is never stored: what is typed in them stays on the page. */
const secretTypes = new Set(['password'])

const isSecretField = (args: ReadonlyArray<Value>): boolean => args.some(arg => isOptions(arg) && secretTypes.has(text(arg['type'] ?? '').toLowerCase()))

const collect = (value: Value | undefined, into: Map<string, 'card' | 'shared'>): void => {
  if (value === undefined || value === null || typeof value !== 'object') return
  if (isList(value)) {
    for (const item of value) collect(item, into)
    return
  }
  if (isAction(value) || isBinding(value)) return
  if (isComponent(value)) {
    if (isSecretField(value.args)) for (const arg of value.args) if (isBinding(arg)) into.set(arg.name, arg.scope)
    for (const arg of value.args) collect(arg, into)
    return
  }
  if (isRecord(value)) for (const item of Object.values(value)) collect(item, into)
}

/** The variables every password field of an evaluated root is bound to, with their scope: kept on the page, never stored. */
export const secretBindings = (root: Value): ReadonlyArray<{ readonly name: string; readonly scope: 'card' | 'shared' }> => {
  const found = new Map<string, 'card' | 'shared'>()
  collect(root, found)
  return [...found].map(([name, scope]) => ({ name, scope }))
}
