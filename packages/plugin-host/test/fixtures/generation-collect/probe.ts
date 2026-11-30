/**
 * What the generation-collect child measures: a token every plugin `setup` allocates, held by nothing but the
 * contribution that closes over it, so a token is collectable exactly when the generation that built it is.
 *
 * One object rather than separate exports, because the only plugin that tracks a token is written at runtime by the
 * child (its content must change on every swap), so nothing on disk imports a bare helper name.
 */
const versions: Array<string> = []
const released: Array<string> = []

const registry = new FinalizationRegistry<string>(version => {
  released.push(version)
})

export const probe = {
  /** The token one generation's setup allocates: the contribution's `run` closes over it and nothing else holds it. */
  track(version: string) {
    const token = { version }
    versions.push(version)
    registry.register(token, version)
    return token
  },
  /** Every version whose setup ran, in order. */
  registered: () => [...versions],
  /** The versions whose token the collector reached, in order. */
  collected: () => [...released],
}
