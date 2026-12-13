import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'

/** The key the detached tap writes and the next request reads, in the Durable Object's own storage. */
export const markerKey = 'wait-until-marker'

/** The operation whose `observe` tap outlives its response. */
export const waitUntilLookup = defineOperation({
  id: 'wait-until.lookup',
  kind: 'query',
  input: Schema.Struct({ label: Schema.String }),
  output: Schema.Struct({ label: Schema.String }),
})

/**
 * What the tap stores. `afterResponse` records whether the response path had already reached its return when the tap
 * built this value, so the ordering the proof is about is asserted as a fact instead of inferred from a timer.
 */
export const Marker = Schema.Struct({ label: Schema.String, afterResponse: Schema.Boolean })
export type Marker = typeof Marker.Type

/**
 * The host seam the kernel names as missing (`packages/kernel/README.md`, `deploy/README.md` Open 4): an `observe`
 * contribution runs in a fiber detached from the call it watches, so a Durable Object has to hand that fiber's promise
 * to `ctx.waitUntil` or workerd cuts its storage I/O once the response returns. This collects what one request's taps
 * produced; `fetch` forwards it.
 */
export class WaitUntilSeam {
  #pending: Array<Promise<unknown>> = []
  #firstRegistration: (() => void) | undefined
  #registered: Promise<void> | undefined

  /** Starts a request: the previous request's promises have already been forwarded. */
  open(): void {
    this.#pending = []
    this.#registered = new Promise<void>(resolve => {
      this.#firstRegistration = resolve
    })
  }

  register(work: Promise<unknown>): void {
    this.#pending.push(work)
    this.#firstRegistration?.()
  }

  /**
   * The promises this request's taps produced. The kernel forks an observer, so it may start after the observed call
   * returned: waiting on the first registration is a signal, not a delay. A tap that never registers leaves this
   * pending, which fails the request loudly instead of forwarding an empty set.
   */
  async take(): Promise<ReadonlyArray<Promise<unknown>>> {
    await this.#registered
    return [...this.#pending]
  }
}
