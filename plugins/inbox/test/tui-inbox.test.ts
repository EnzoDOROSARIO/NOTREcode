import { assert, describe, it } from '@effect/vitest'
import type { ScreenRow } from '@notrecode/cli-plugin/tui'
import { InboxActions, type InboxItem } from '../src/contracts.ts'
import inboxScreen from '../src/tui/inbox.ts'

/**
 * The TUI's Inbox screen: the rows `inbox.list` answers, Enter on the thread a row names, and the keys a notice's own
 * actions offer (`a`/`d` one press, `u` a confirmed action after the second press), each sending `inbox.act` the row and
 * event reference, never the target operation.
 */

const accessRequest = (change: Partial<InboxItem> = {}): InboxItem => ({
  id: 'n1',
  participant: { id: 'owner', kind: 'human', installation: null },
  thread: null,
  runId: null,
  kind: 'notification',
  needsYou: true,
  title: 'Someone asks to sign in to 127.0.0.1:3000',
  body: 'Compare the code with the browser.',
  url: null,
  source: null,
  status: 'unread',
  createdAt: 0,
  updatedAt: 0,
  notification: {
    producer: 'web-auth',
    kind: 'web.access-request',
    kindVersion: 1,
    eventId: 'e1',
    severity: 'blocking',
    subject: { kind: 'web.access-request', id: 'RHEJ1-5Z8S8', label: 'work-jazz' },
    actions: [
      { id: 'approve', label: 'Approve', operation: 'web.approveAccess', fields: [], style: 'primary' },
      { id: 'deny', label: 'Deny', operation: 'web.denyAccess', fields: [], style: 'danger' },
    ],
    groupKey: 'web.access-request',
  },
  seenAt: null,
  archivedAt: null,
  snooze: null,
  expiresAt: Number.MAX_SAFE_INTEGER,
  resolvedAt: null,
  resolution: null,
  ...change,
})

const updateNotice = (change: Partial<InboxItem> = {}): InboxItem =>
  accessRequest({
    id: 'n2',
    needsYou: false,
    title: 'Claude Code 2.1.0 is available (you run 2.0.3)',
    body: 'Update all from Settings › Harnesses.',
    notification: {
      producer: 'ai-accounts',
      kind: 'harness.update-available',
      kindVersion: 1,
      eventId: 'e2',
      severity: 'info',
      subject: { kind: 'harness.update-available', id: 'claude', label: 'Claude Code 2.1.0' },
      actions: [
        {
          id: 'update',
          label: 'Update',
          operation: 'harness.updateNow',
          fields: [],
          style: 'primary',
          confirmation: { title: 'Update this CLI?', confirm: 'Update', cancel: 'Cancel' },
        },
      ],
      groupKey: 'harness.update-available',
    },
    ...change,
  })

const rowsOf = (...items: ReadonlyArray<InboxItem>): ReadonlyArray<ScreenRow> => inboxScreen.rows({ items: [...items] }, undefined, { now: 10 })

const only = (...items: ReadonlyArray<InboxItem>): ScreenRow => {
  const [row] = rowsOf(...items)
  if (row === undefined) throw new Error('no row')
  return row
}

const action = (key: string) => {
  const found = inboxScreen.actions.find(each => each.key === key)
  if (found === undefined) throw new Error(`key ${key} is not declared`)
  return found
}

/** The keys a row offers, as the footer lists them. */
const keysOf = (row: ScreenRow) => inboxScreen.actions.filter(each => each.appliesTo === undefined || each.appliesTo(row)).map(each => each.key)

describe('the TUI Inbox screen', () => {
  it('lists what needs the person first, under its own section, with the subject of a decision in the detail', () => {
    const rows = rowsOf(accessRequest(), updateNotice())
    assert.deepStrictEqual(
      rows.map(row => [row.section, row.label]),
      [
        ['needs you', '! Someone asks to sign in to 127.0.0.1:3000'],
        ['unread', '  Claude Code 2.1.0 is available (you run 2.0.3)'],
      ],
    )
    assert.include(rows[0]?.detail ?? '', 'work-jazz', 'the sign-in names its match code')
  })

  it('a and d answer a sign-in with the row and event reference, never the target operation', () => {
    const row = only(accessRequest())
    assert.deepStrictEqual(keysOf(row), ['r', 'a', 'd'])
    assert.deepStrictEqual(action('a').input(row), { id: 'n1', eventId: 'e1', action: 'approve' })
    assert.deepStrictEqual(action('d').input(row), { id: 'n1', eventId: 'e1', action: 'deny' })
    assert.strictEqual(action('a').operation, 'inbox.act')
    assert.isTrue(action('a').human, 'a paired agent never answers for the person')
  })

  it('offers no answer once the request is decided or expired', () => {
    for (const item of [accessRequest({ resolvedAt: 1, resolution: 'resolved' }), accessRequest({ expiresAt: 1 })])
      assert.deepStrictEqual(keysOf(only(item)), ['r'])
  })

  it('u runs a confirmed action on the second press, sent confirmed', () => {
    const row = only(updateNotice())
    assert.deepStrictEqual(keysOf(row), ['r', 'u'])
    assert.isTrue(action('u').confirm, 'the first press asks')
    assert.deepStrictEqual(action('u').input(row), { id: 'n2', eventId: 'e2', action: 'update', confirm: true })
    assert.deepStrictEqual(keysOf(only(updateNotice({ resolvedAt: 1, resolution: 'resolved' }))), ['r'])
  })

  it('Enter opens the thread a row waits in, r marks it read', () => {
    const row = only(accessRequest({ thread: 't1' }))
    assert.strictEqual(inboxScreen.open?.(row), 't1')
    assert.strictEqual(inboxScreen.open?.(only(accessRequest())), null)
    assert.deepStrictEqual(action('r').input(row), { ids: ['n1'] })
  })

  it('says who asks before the body, as the web row does', () => {
    const row = only(
      accessRequest({ kind: 'needsApproval', title: 'Which style?', body: 'Which style?', reason: 'codex asked you', notification: null, expiresAt: null }),
    )
    assert.strictEqual(row.detail, 'codex asked you · Which style?')
  })
})

describe('the confirmed-action contract', () => {
  it('lists only the actions that carry a confirmation, and sends them with confirm', () => {
    const item = updateNotice()
    assert.deepStrictEqual(
      InboxActions.confirmed(item, 0).map(entry => entry.id),
      ['update'],
    )
    assert.deepStrictEqual(InboxActions.oneClick(item, 0), [])
    assert.deepStrictEqual(InboxActions.callConfirmed(item, 'update', 0), { id: 'n2', eventId: 'e2', action: 'update', confirm: true })
    assert.strictEqual(InboxActions.callConfirmed(item, 'approve', 0), undefined)
    assert.strictEqual(InboxActions.callConfirmed(updateNotice({ resolvedAt: 1, resolution: 'resolved' }), 'update', 0), undefined)
  })
})
