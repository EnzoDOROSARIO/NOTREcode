import type { InvokeError } from '@notrecode/kernel/errors'
import { Context, type Effect } from 'effect'
import type { ProvisionDelivery, ProvisionFailure } from './provision-contracts.ts'

/**
 * The provisioning transport seam: how one sealed delivery gets from this machine to the machine it was sealed for. The
 * operations decide what may travel, seal it and record it; the transport only carries bytes, so the relay (a frame to a
 * paired device), a LAN carrier and a test's two in-process installations are the same seam and none of them can widen
 * what is sent. Nothing loads one by default: without a transport `accounts.provision.send` refuses `transport` and
 * nothing leaves the machine.
 */
export interface ProvisionTransportShape {
  /** Short name a refusal and a span can name (`relay`, `in-process`). */
  readonly id: string
  /**
   * Hand one sealed delivery to the machine it is for and answer once it left this one. The receiving machine opens it
   * with `accounts.provision.receive`; a transport never reads or unwraps an envelope itself. A transport that reaches the
   * machine in this call answers that machine's own `ProvisionFailure` (an envelope sealed for another key, an expired
   * one), so the sender's refusal is the receiving machine's reason and not a transport guess.
   */
  readonly deliver: (delivery: ProvisionDelivery) => Effect.Effect<void, ProvisionFailure | InvokeError>
}

export class ProvisionTransport extends Context.Service<ProvisionTransport, ProvisionTransportShape>()('@notrecode/ai-accounts/ProvisionTransport') {}
