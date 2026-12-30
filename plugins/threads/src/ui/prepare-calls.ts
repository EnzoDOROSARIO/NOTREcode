/** How long one page waits before asking the same `prepares` operation again. */
const cooldownMs = 60_000

interface PrepareCalls {
  /** Operations due for a call at `now`, marked asked and under way. */
  readonly due: (operations: ReadonlyArray<string>, now: number) => ReadonlyArray<string>
  /** The call for `operation` ended, so a later approach can ask again once its minute passed. */
  readonly ended: (operation: string) => void
}

/** One page's prepared calls: at most one per operation per minute, never a second while one is under way. */
export const makePrepareCalls = (): PrepareCalls => {
  const askedAt = new Map<string, number>()
  const underway = new Set<string>()

  return {
    due: (operations, now) => {
      const due = [...new Set(operations)].filter(operation => {
        if (underway.has(operation)) return false
        const asked = askedAt.get(operation)
        return asked === undefined || now - asked >= cooldownMs
      })
      for (const operation of due) {
        underway.add(operation)
        askedAt.set(operation, now)
      }

      return due
    },
    ended: operation => {
      underway.delete(operation)
    },
  }
}
