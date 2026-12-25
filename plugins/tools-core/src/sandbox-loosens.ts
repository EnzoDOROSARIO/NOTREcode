import { Option, Schema } from 'effect'
import { SandboxOptions } from './sandbox-settings.ts'

const readSandbox = Schema.decodeUnknownOption(SandboxOptions)
const capFields = ['memoryMb', 'memoryCgroupMb', 'fileSizeMb', 'openFiles', 'processes'] as const

/**
 * Whether a change of `tools.sandbox` lets a command do more. A document that sets none may stand over another that
 * enforces one, so its first value has to enforce; a value nobody can read counts as looser.
 */
export const loosensSandbox = (before: Schema.Json | undefined, after: Schema.Json | undefined): boolean => {
  const was = before === undefined ? undefined : Option.getOrUndefined(readSandbox(before))
  if (was !== undefined && was.mode !== 'enforce') return false
  const now = Option.getOrUndefined(readSandbox(after ?? {}))
  if (now?.mode !== 'enforce') return true
  if (was === undefined) return false
  const writable = new Set(was.allowWrite)

  return (
    (now.network === true && was.network !== true) ||
    (now.allowWrite ?? []).some(folder => !writable.has(folder)) ||
    capFields.some(field => {
      const cap = was[field]
      return cap !== undefined && (now[field] ?? Infinity) > cap
    }) ||
    now.bwrap !== was.bwrap
  )
}
