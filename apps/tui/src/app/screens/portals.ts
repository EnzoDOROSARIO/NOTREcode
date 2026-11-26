import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const Portal = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  owner: Schema.String,
  /** Absent for a caller without the `manage` right: the owner's port is not theirs to learn. */
  port: Schema.optionalKey(Schema.Number),
  process: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.Number,
  closedAt: Schema.NullOr(Schema.Number),
  status: Schema.Literals(['open', 'closed', 'expired']),
})

const RowKey = Schema.Struct({ portal: Schema.String })

const Link = Schema.Struct({ link: Schema.String })
const Ticket = Schema.Struct({ url: Schema.String })

/** How a portal reads at a glance: a filled dot is reachable, a square was closed, a hollow one ran out. */
const glyphs = { open: '●', closed: '■', expired: '○' } satisfies Record<Schema.Schema.Type<typeof Portal>['status'], string>

/** `2023-11-15 06:13` in UTC: the moment a portal stops, the same in every terminal. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).portal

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

/** The link a teammate runs `mao portals attach` with, and the command that needs it. */
const linkText = (output: Schema.Json): string => {
  const { link } = ScreenSpecs.decode(Link, output)
  return [`${link}`, '', `mao portals attach ${link}`].join('\n')
}

/** The single-use browser URL, and the one thing a terminal cannot do with it. */
const ticketText = (output: Schema.Json): string => {
  const { url } = ScreenSpecs.decode(Ticket, output)
  return [url, '', 'single use, valid 60 seconds: open it in a browser on this machine.'].join('\n')
}

/** One thread's local dev servers as portals: extend one, close it, or carry its link somewhere else. */
export const portalsScreen: ScreenSpec = {
  id: 'portals',
  title: 'Portals',
  slash: 'portals',
  load: { operation: 'portals.list', input: context => ({ thread: context.thread ?? '' }) },
  rows,
  actions: [
    {
      key: 'e',
      label: 'Extend 1 h',
      operation: 'portals.extend',
      // The default lifetime past the plan's 8 hours: long enough for another working block, well under `portals.maxTtlSeconds`.
      input: row => ({ portal: keyOf(row), ttlSeconds: 3_600 }),
      confirm: false,
      after: 'reload',
    },
    {
      key: 'x',
      label: 'Close',
      operation: 'portals.close',
      input: row => ({ id: keyOf(row), confirm: true }),
      confirm: true,
      after: 'reload',
    },
    {
      key: 'l',
      label: 'Link',
      operation: 'portals.link',
      input: row => ({ id: keyOf(row) }),
      confirm: false,
      after: 'result',
      format: linkText,
    },
    {
      key: 't',
      label: 'Browser link',
      operation: 'portals.ticket',
      input: row => ({ id: keyOf(row) }),
      confirm: false,
      after: 'result',
      format: ticketText,
    },
  ],
}
