import type { TransportClient } from '@maocode/transport/client'
import { Context, Predicate } from 'effect'

/** The host's existing connection. All calls keep the same kernel checks as the page's other calls. */
export class KernelClient extends Context.Service<KernelClient, TransportClient>()('maocode/web/KernelClient') {}

/**
 * Whether a call was refused because this page's credential may not reach the operation at all (the server's exposure
 * or the credential's ceiling, both refused by the transport). Retrying cannot help, so a contribution whose read is
 * refused this way has nothing to show this person. A policy's refusal (a guest without a steer grant) is not this:
 * it answers a person's own action, which must say why.
 */
export const isNotExposed = (error: unknown): boolean =>
  Predicate.isTagged(error, 'OperationDenied') && Predicate.hasProperty(error, 'by') && error.by === 'transport'
