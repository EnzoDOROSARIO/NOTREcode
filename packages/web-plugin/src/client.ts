import type { TransportClient } from '@maocode/transport/client'
import { Context } from 'effect'

/** The host's existing connection. All calls keep the same kernel checks as the page's other calls. */
export class KernelClient extends Context.Service<KernelClient, TransportClient>()('maocode/web/KernelClient') {}
