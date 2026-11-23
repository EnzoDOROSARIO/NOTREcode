import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { KeyIdentities } from './identity.ts'

/** Every platform service the PoC needs on Node, provided once by each entry point (host process, tests, bench). */
export const NodeFederationLayer = Layer.mergeAll(KeyIdentities.layer.pipe(Layer.provideMerge(NodeCrypto.layer)), FetchHttpClient.layer, NodeServices.layer)
