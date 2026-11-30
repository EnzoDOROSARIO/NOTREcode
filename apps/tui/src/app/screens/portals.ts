import { Schema } from 'effect'
// The registry's own widened availability, which carries the model's `place`: this screen's gate reads whose server it is.
import type { ScreenPlace } from './index.ts'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const Portal = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  owner: Schema.String,
  /** Absent for a caller without the `manage` right: the owner's port is not theirs to learn. */
  port: Schema.optionalKey(Schema.Number),
  /** Absent wherever `port` is: a reader sees neither what runs, nor where, on the owner's machine. */
  process: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.Number,
  closedAt: Schema.NullOr(Schema.Number),
  status: Schema.Literals(['open', 'closed', 'expired']),
})

/** How a portal reads at a glance: a filled dot is reachable, a square was closed, a hollow one ran out. */
const glyphs = { open: '●', closed: '■', expired: '○' } satisfies Record<Schema.Schema.Type<typeof Portal>['status'], string>

/** `2023-11-15 06:13` in UTC: the moment a portal stops, the same in every terminal. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(Portal), output).map(portal => {
    const address = portal.port === undefined ? portal.owner : `127.0.0.1:${portal.port}`
    const lifetime = portal.closedAt === null ? `expires ${moment(portal.expiresAt)}` : `until ${moment(portal.closedAt)}`
    return {
      key: portal.id,
      label: `${glyphs[portal.status]} ${portal.title}`,
      detail: `${portal.status} · ${address} · ${lifetime}`,
      section: portal.status,
      data: { portal: portal.id },
    }
  })

/**
 * One thread's local dev servers as portals, read-only: the exposure of a machine's port, the lifetime it was granted and
 * where it stands. Extending, closing and minting a browser ticket each start or widen an exposure, so they keep their
 * operation forms (and their guards, including the approval past `portals.maxTtlSeconds`) until a permissions-aware
 * action exists; this screen never overrides the exposure of the operations it reads.
 */
export const portalsScreen: ScreenSpec = {
  id: 'portals',
  title: 'Portals',
  slash: 'portals',
  // `portals.list` takes `thread`, not the `threadId` every other screen's operation names: the contract is not papered over.
  load: { operation: 'portals.list', input: context => ({ thread: context.thread ?? '' }) },
  // This installation's own server runs the same plugins as `mao portals`, so the screen is listed from the first frame
  // and says how to turn its plugin on; a server the user chose only offers what it exposes in `tools.list`. The place
  // says whose server it is: `mao tui` reaching its own daemon is a `remote` channel and still a `local` place.
  when: (model: ScreenPlace): boolean =>
    model.selected !== null && ((model.place ?? model.channel) === 'local' || (model.tools ?? []).some(tool => tool.operation === 'portals.list')),
  rows,
  actions: [],
}
