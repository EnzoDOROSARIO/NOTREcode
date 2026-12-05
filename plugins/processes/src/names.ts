/** A terminal's record name is `terminal:<thread or here>:<key>` (the terminal plugin): its parts, or null for any other. */
const terminalParts = (name: string): { readonly thread: string | null; readonly key: string } | null => {
  const match = /^terminal:([^:]+):(.+)$/u.exec(name)
  if (match === null) return null
  return { thread: match[1] === 'here' ? null : (match[1] ?? null), key: match[2] ?? '' }
}

/** The thread that started a process: its record's, else the one a terminal's name carries. */
const threadOf = (record: { readonly name: string; readonly thread: string | null }): string | null =>
  record.thread ?? terminalParts(record.name)?.thread ?? null

/** What a person calls a process: `Terminal p228` for a terminal (VS Code's tab names), its own name otherwise. */
const displayName = (name: string): string => {
  const terminal = terminalParts(name)
  return terminal === null ? name : `Terminal ${terminal.key}`
}

export const ProcessNames = { threadOf, displayName }
