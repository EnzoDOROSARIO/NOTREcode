import type { DurableObjectState } from '@cloudflare/workers-types'
import { Option, Schema } from 'effect'
import type { Wake } from '../../../src/alarm-scheduler.ts'
import { ThreadsObject, type WorkerEnv } from '../../../src/worker.ts'

/** One wake the queue route takes: its instant, its thread and the payload its consumer reads. */
const QueuedWake = Schema.Struct({ at: Schema.Number, thread: Schema.String, payload: Schema.optional(Schema.Json) })
const QueueRequest = Schema.Struct({ wakes: Schema.Array(QueuedWake) })
const decodeQueueRequest = Schema.decodeUnknownOption(QueueRequest)

/** A payload that tells the consumer to refuse the wake; every other payload is accepted. */
const Refusal = Schema.Struct({ refuse: Schema.Literal(true) })
const decodeRefusal = Schema.decodeUnknownOption(Refusal)

/** What the consumer records for one claimed wake, in the order the alarm handed it over. */
interface Attempt {
  readonly id: string
  readonly thread: string
  readonly at: number
}

/** The wakes the consumer accepted and the ones it refused, in attempt order, so the test reads order, not inferring it. */
interface DeliveryLog {
  readonly delivered: Array<Attempt>
  readonly refused: Array<Attempt>
}

interface Snapshot extends DeliveryLog {
  readonly wakes: ReadonlyArray<Wake>
  readonly alarmAt: number | null
}

interface Tick extends Snapshot {
  /** The bounded error the production alarm raised, or `null` when every claimed wake went through. */
  readonly error: string | null
}

const attemptOf = (wake: Wake): Attempt => ({ id: wake.id, thread: wake.thread, at: wake.at })

/**
 * The production `ThreadsObject` with a fixture-supplied consumer and the two routes this proof needs: queue wakes due
 * at named instants, and run one alarm tick on demand, which reports what it delivered or refused. The consumer refuses a
 * wake whose payload says `{"refuse": true}` and accepts every other one, so one reclaiming failure can be isolated from
 * its siblings.
 *
 * The queue route clears the object's alarm after scheduling, so the test owns every `alarm()` call: workerd's own
 * alarm would otherwise claim the batch on the host clock and the delivery order under test would race it.
 */
export class DeliveryObject extends ThreadsObject {
  readonly #state: DurableObjectState
  readonly #log: DeliveryLog

  constructor(state: DurableObjectState, env: WorkerEnv) {
    const log: DeliveryLog = { delivered: [], refused: [] }
    super(state, env, {
      deliver: async wake => {
        const attempt = attemptOf(wake)
        if (Option.isSome(decodeRefusal(wake.payload))) {
          log.refused.push(attempt)
          throw new Error(`the fixture consumer refuses the wake for ${wake.thread}`)
        }
        log.delivered.push(attempt)
      },
    })
    this.#state = state
    this.#log = log
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/delivery/queue' && request.method === 'POST') return Response.json(await this.#queue(request))
    if (url.pathname === '/delivery/alarm' && request.method === 'POST') return Response.json(await this.#tick())
    return super.fetch(request)
  }

  async #snapshot(): Promise<Snapshot> {
    return {
      delivered: this.#log.delivered,
      refused: this.#log.refused,
      wakes: await this.alarms.list(),
      alarmAt: await this.#state.storage.getAlarm(),
    }
  }

  async #queue(request: Request): Promise<{ readonly error: string } | { readonly wakes: ReadonlyArray<Wake>; readonly alarmAt: number | null }> {
    const body = decodeQueueRequest(await request.json())
    if (Option.isNone(body)) return { error: 'wakes: [{ at: number, thread: string, payload?: JSON }]' }
    const wakes: Array<Wake> = []
    for (const wake of body.value.wakes) wakes.push(await this.alarms.schedule(wake))
    await this.#state.storage.deleteAlarm()
    return { wakes, alarmAt: await this.#state.storage.getAlarm() }
  }

  /** One production alarm tick, its thrown error reported as data so the assertion can read it. */
  async #tick(): Promise<Tick> {
    let error: string | null = null
    try {
      await this.alarm()
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    return { error, ...(await this.#snapshot()) }
  }
}

export default {
  fetch: (request: Request, env: WorkerEnv): Promise<Response> =>
    env.THREADS.getByName(request.headers.get('x-notrecode-installation') ?? 'default').fetch(request),
}
