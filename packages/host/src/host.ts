import { Context, Layer } from 'effect'
import type { HostShape } from './contracts.ts'
import { nodeHost } from './node.ts'

/**
 * The host process. A `Context.Reference` whose default is the Node adapter, so plugin setup needs no new service
 * and an entry point that provides nothing keeps working; a test or another runtime provides its own with
 * `Layer.succeed(Host, …)`.
 */
export const Host = Context.Reference<HostShape>('@notrecode/host/Host', { defaultValue: () => nodeHost })

/** Provides the Node adapter explicitly, at an entry point that wants to say so. */
export const layerNode: Layer.Layer<never> = Layer.succeed(Host, nodeHost)
