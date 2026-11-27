/**
 * The iroh binding, behind one module so a release build can ship it, or not, without touching the carrier: the shared
 * bundle externals (`tooling/build-externals.ts`) keep `@number0/iroh` external because Rolldown cannot bundle the platform `.node`
 * prebuild and Bun cannot embed it. A target with no prebuild next to the binary (Intel Macs, and every release asset
 * today) answers `undefined`, which the carrier reports as `IrohUnavailable` so the path ladder falls back instead of a
 * failed plugin generation.
 */
export type Iroh = typeof import('@number0/iroh')

/** A package that is absent on this platform (no prebuild for it) is not an error: a genuine load failure still throws. */
const isMissingBinding = (cause: unknown): boolean => {
  if (typeof cause !== 'object' || cause === null) return false
  const code = 'code' in cause ? cause.code : undefined
  const message = cause instanceof Error ? cause.message : ''
  return code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND' || /Cannot find (module|package) '@number0\/iroh(-[a-z0-9-]+)?'/u.test(message)
}

export const loadIroh = async (): Promise<Iroh | undefined> => {
  try {
    return await import('@number0/iroh')
  } catch (cause) {
    if (isMissingBinding(cause)) return undefined
    throw cause
  }
}
