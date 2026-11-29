import type { DurableObjectState } from '@cloudflare/workers-types'
import { Schema } from 'effect'
import { ThreadsObject, type WorkerEnv } from '../../../src/worker.ts'

/** The body `POST /alarms/schedule` takes: the instant a wake is due, its thread and an opaque payload. */
const AlarmRequest = Schema.Struct({
  at: Schema.Number,
  thread: Schema.String,
  payload: Schema.optional(Schema.Json),
})
const decodeAlarmRequest = Schema.decodeUnknownOption(AlarmRequest)

/**
 * The key this fixture's delivery appends to: every wake the alarm actually delivered, in delivery order, so a second
 * delivery of one wake is visible as a second entry.
 */
const firedKey = 'alarm.fired'

const readFired = async (state: DurableObjectState): Promise<ReadonlyArray<Schema.Json>> =>
  (await state.storage.get<ReadonlyArray<Schema.Json>>(firedKey)) ?? []

/**
 * The production `ThreadsObject` plus the routes this proof drives: schedule a wake, list what is pending and where the
 * alarm is armed, force one extra alarm tick (workerd's at-least-once redelivery), read the delivery log, cancel a wake.
 * Every other route is the kernel's own, answered by the base class.
 */
export class AlarmObject extends ThreadsObject {
  readonly #state: DurableObjectState

  constructor(state: DurableObjectState, env: WorkerEnv) {
    super(state, env, {
      deliver: async wake => {
        await state.storage.put(firedKey, [...(await readFired(state)), wake])
      },
    })
    this.#state = state
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/alarms/ready') return Response.json({ alarm: typeof this.alarm })
    if (url.pathname === '/alarms' && request.method === 'GET')
      return Response.json({ wakes: await this.alarms.list(), alarmAt: await this.#state.storage.getAlarm() })
    if (url.pathname === '/alarms/fired') return Response.json({ fired: await readFired(this.#state) })
    if (url.pathname === '/alarms/schedule' && request.method === 'POST') {
      const body = decodeAlarmRequest(await request.json())
      if (body._tag === 'None') return Response.json({ _tag: 'InvalidInput', message: 'at (number), thread (string)' }, { status: 400 })
      return Response.json({ wake: await this.alarms.schedule(body.value) })
    }
    if (url.pathname === '/alarms/alarm' && request.method === 'POST') {
      await this.alarm()
      return Response.json({ fired: await readFired(this.#state) })
    }
    if (url.pathname.startsWith('/alarms/') && request.method === 'DELETE')
      return Response.json({ cancelled: await this.alarms.cancel(url.pathname.slice('/alarms/'.length)) })
    return super.fetch(request)
  }
}

export default {
  fetch: (request: Request, env: WorkerEnv): Promise<Response> =>
    env.THREADS.getByName(request.headers.get('x-maocode-installation') ?? 'default').fetch(request),
}
