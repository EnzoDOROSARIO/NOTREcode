import { type ScreenAvailability, type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'

/** What `fleet.workers` answers, one summary per worker the coordinator holds a lease for (`./contracts.ts`). */
const Workers = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    cpus: Schema.Number,
    slots: Schema.Number,
    tools: Schema.Array(Schema.String),
    platform: Schema.String,
    cachedBlobs: Schema.Number,
    labels: Schema.Array(Schema.String),
    outstanding: Schema.Number,
    draining: Schema.Boolean,
  }),
)

/** A worker's lease as the coordinator reports it: what it holds now, and whether it still takes new work. */
const leaseOf = (worker: { readonly outstanding: number; readonly draining: boolean }) =>
  worker.draining ? 'draining' : worker.outstanding === 0 ? 'idle' : `${worker.outstanding} in flight`

/** One row per connected worker: its machine, its slots and the lease it is on. An empty fleet says how to enroll one. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const workers = ScreenSpecs.decode(Workers, output)
  if (workers.length === 0)
    return [
      {
        key: 'none',
        label: 'no workers connected',
        detail: '`notre fleet enroll` prints the join command for the other machine',
        section: 'workers',
        data: { id: '' },
      },
    ]
  return workers.map(worker => ({
    key: worker.id,
    label: `● ${worker.id}`,
    detail: [worker.platform, TextKit.plural({ count: worker.slots, one: 'slot' }), leaseOf(worker)].join(' · '),
    section: 'workers',
    data: { id: worker.id },
  }))
}

/** A screen whose operation this connection does not serve has nothing to list, so it never opens on one. */
const served = (model: ScreenAvailability) => model.tools === null || model.tools.some(tool => tool.operation === 'fleet.workers')

/**
 * The workers this installation's coordinator holds, read-only. Enrolling a machine and running work on one stay on
 * `notre fleet enroll` and `notre fleet run`: the terminal lists what is connected, it never takes a worker.
 */
const fleetScreen: ScreenSpec = {
  id: 'fleet',
  title: 'Fleet',
  slash: 'fleet',
  load: { operation: 'fleet.workers', input: () => ({}) },
  when: served,
  rows,
  actions: [],
}

export default fleetScreen
