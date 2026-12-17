import type { AccountKind } from './contracts.ts'

// oxlint-disable-next-line notrecode/no-module-state -- a memoized formatter; a fresh copy makes another
let codexResetClock: Intl.DateTimeFormat | undefined

export const quotaResetLabel = (kind: AccountKind, at: number): string => {
  if (kind !== 'codex') return new Date(at).toISOString()
  codexResetClock ??= new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return codexResetClock.format(at)
}
