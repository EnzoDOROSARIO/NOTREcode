import { Effect, Layer } from 'effect'

/**
 * The HTTP client a command calls a server on this machine with. Loaded at the first call: the module behind it brings the
 * fetch client along, and every command loads the files that use this one, most of them without calling anything.
 */
export const nodeHttp = Layer.unwrap(
  Effect.map(
    Effect.promise(() => import('@effect/platform-node/NodeHttpClient')),
    module => module.layerNodeHttp,
  ),
)
