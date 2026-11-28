import { Option } from 'effect'
import type { ExternalProtocol } from './contracts.ts'

/**
 * The protocols a boot can resolve: the ids an `agent.external` runtime may name. Explicit, never a scan: the adapter
 * that ships a CLI passes its own protocol, so a third-party provider registers here instead of editing the built-ins.
 */
export interface ProtocolRegistry {
  /** The protocol registered under `id`, or none: an `UnknownProtocol` is the caller's to raise. */
  readonly of: (id: string) => Option.Option<ExternalProtocol>
  /** Every id this registry holds, for an error that names the alternatives. */
  readonly known: () => ReadonlyArray<string>
}

export const protocolRegistry = (protocols: ReadonlyArray<ExternalProtocol>): ProtocolRegistry => {
  const byId = new Map(protocols.map(protocol => [protocol.id, protocol]))
  return {
    of: id => Option.fromNullishOr(byId.get(id)),
    known: () => [...byId.keys()],
  }
}
