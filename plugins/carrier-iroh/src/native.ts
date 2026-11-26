/**
 * The iroh binding, behind one module so a bundler can swap it per target: `bun build --compile` replaces this file with
 * a `require` of the platform package the binary embeds (`@number0/iroh-darwin-arm64` here), as `poc/iroh-carrier`
 * proves. A target with no prebuild (Intel Macs) answers `undefined`, which the carrier reports as `IrohUnavailable` so
 * the path ladder falls back instead of a failed plugin generation.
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
