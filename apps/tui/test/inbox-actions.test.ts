import { assert, describe, it } from '@effect/vitest'
import type { InboxItem } from '@maocode/inbox/contracts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'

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
    producer: 'web-app',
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

const inbox = (item: InboxItem): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  overlay: { _tag: 'Inbox', index: 0 },
  inboxItems: [item],
})

const pressChar = (model: Model, text: string) => Update.apply(model, { _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })

describe('the inbox card for a sign-in request', () => {
  it('shows the match code and the a/d keys, and each key calls its operation with the subject id', () => {
    const model = inbox(accessRequest())
    const text = Canvas.toPlainText(view(model, darkTheme).screen)
    assert.include(text, 'Match code: work-jazz')
    assert.include(text, 'a Approve   d Deny')
    assert.deepStrictEqual(pressChar(model, 'a').commands, [
      { _tag: 'DecideInbox', operation: 'web.approveAccess', input: { id: 'RHEJ1-5Z8S8' }, action: 'approve' },
    ])
    assert.deepStrictEqual(pressChar(model, 'd').commands, [{ _tag: 'DecideInbox', operation: 'web.denyAccess', input: { id: 'RHEJ1-5Z8S8' }, action: 'deny' }])
  })

  it('offers nothing once the request is decided or expired', () => {
    for (const item of [accessRequest({ resolvedAt: 1, resolution: 'resolved' }), accessRequest({ expiresAt: 1 })]) {
      const model = inbox(item)
      assert.notInclude(Canvas.toPlainText(view(model, darkTheme).screen), 'a Approve')
      assert.deepStrictEqual(pressChar(model, 'a').commands, [])
    }
  })
})
