import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { PairingMethod, PairingRequest, pairingDecide, pairingMethods, pairingRequests } from '../contracts.ts'

/**
 * The pairing requests a joiner is waiting on, and the methods that can mint one.
 *
 * A decision is the person's: they compare the match code on both screens before they answer, so the screen offers two
 * keys and no default — Enter answers nothing when the row names no thread, and each key asks once before it runs. The
 * kernel flags `pairing.decide` as an approval, which is what the terminal's paired-agent channel refuses, so the same
 * choice is not reachable from an agent driving this terminal.
 */

/** What a row's actions read: the request it would decide, and the method that routes the decision. */
const RowKey = Schema.Struct({ request: Schema.String, method: Schema.String })

/** The request a row names; a method row names none, and says which row to pick instead of sending a call. */
const requestOf = (row: ScreenRow) => {
  const key = ScreenSpecs.decode(RowKey, row.data)
  if (key.request === '') throw new Error('this row is a method: pick a joiner waiting above, then a or d')
  return key
}

/** One row per waiting joiner: who asked, the code both screens show, and what it presented as itself. */
const requestRows = (requests: ReadonlyArray<PairingRequest>): ReadonlyArray<ScreenRow> =>
  requests.length === 0
    ? [
        {
          key: 'none',
          label: 'No pairing request is waiting',
          detail: 'notre pairing offer code',
          section: 'waiting for you',
          data: { request: '', method: '' },
        },
      ]
    : requests.map(entry => ({
        key: `request:${entry.id}`,
        label: `${entry.code === null ? '○' : '●'} ${entry.name}`,
        // The two things a person decides on: which method asked, and the code both screens show (`null` when the
        // method has none, so the row says there is nothing to compare rather than staying silent).
        detail: `${entry.method} · ${entry.code === null ? 'no code to compare' : `match code ${entry.code}`}`,
        section: 'waiting for you',
        data: { request: entry.id, method: entry.method },
      }))

/** One row per installed method: the ways it presents an offer, and whether the owner decides at all. */
const methodRows = (methods: ReadonlyArray<PairingMethod>): ReadonlyArray<ScreenRow> =>
  methods.map(method => ({
    key: `method:${method.id}`,
    label: `${method.needsOwnerDecision ? '?' : '·'} ${method.label}`,
    detail: [
      method.presents.length === 0 ? 'delivers itself' : `shows ${method.presents.join(', ')}`,
      method.needsOwnerDecision ? 'you decide' : 'no decision',
    ].join(' · '),
    section: 'offer methods',
    data: { request: '', method: method.id },
  }))

const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => [
  ...requestRows(ScreenSpecs.decode(Schema.Array(PairingRequest), output)),
  ...(also === undefined ? [] : methodRows(ScreenSpecs.decode(Schema.Array(PairingMethod), also))),
]

/** One answer: the request under the row, its method, and the person's own choice. */
const answer = (allow: boolean) => ({
  key: allow ? 'a' : 'd',
  label: allow ? 'Allow' : 'Deny',
  operation: pairingDecide.id,
  input: (row: ScreenRow) => {
    const key = requestOf(row)
    return { request: key.request, method: key.method, allow, confirm: true }
  },
  // The match code on both screens is the consent: one press asks, the next decides, and the reload shows the list
  // without the joiner it answered.
  confirm: true,
  after: 'reload' as const,
})

const pairingScreen: ScreenSpec = {
  id: 'pairing',
  title: 'Pairing',
  slash: 'pairing',
  load: { operation: pairingRequests.id, input: () => ({}) },
  // The methods a person can hand out sit beside the requests: one read each, one section each.
  also: { operation: pairingMethods.id, input: () => ({}) },
  rows,
  actions: [answer(true), answer(false)],
}

export default pairingScreen
