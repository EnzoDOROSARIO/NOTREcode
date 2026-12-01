import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'

import { runsPlugin } from '@maocode/runs'
import { threadsPlugin } from '@maocode/threads'
import { Effect, FileSystem, Path } from 'effect'
import { type AttentionItem, deliverDesktopNotification, desktopNotificationsPlugin, inboxPlugin, notificationsDeliver } from '../src/index.ts'
import { aliceRef, database } from './harness.ts'

const item = (overrides: Partial<AttentionItem> = {}): AttentionItem => ({
  id: 'item-1',
  participant: aliceRef,
  thread: 'thread-1',
  runId: 'run-1',
  kind: 'needsApproval',
  needsYou: true,
  title: 'Approval needed: ship',
  body: 'ship the build?',
  url: null,
  source: null,
  status: 'unread',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
})

describe('desktop notifications', () => {
  it.live('runs the configured command with one osascript program, quoted on a single line', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const log = path.join(directory, 'delivered.log')
      const script = path.join(directory, 'notify.sh')
      yield* fs.writeFileString(script, `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(log)}\n`)
      yield* fs.chmod(script, 0o755)

      const quoted = item({ title: 'Quote "test"', body: 'he said "ship"\nthen left' })
      const delivered = yield* deliverDesktopNotification({ command: script })(quoted)
      assert.isTrue(delivered)

      const lines = (yield* fs.readFileString(log)).trim().split('\n')
      assert.deepStrictEqual(lines.slice(0, 1), ['-e'])
      const program = lines[1] ?? ''
      assert.isTrue(program.startsWith('display notification "'))
      // A newline in the body would split the AppleScript literal, so it is folded into one line.
      assert.include(program, 'he said \\"ship\\" then left')
      assert.include(program, 'with title "Quote \\"test\\""')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )

  it.live('a routed sound becomes one AppleScript `sound name`, and a silent category passes none', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const log = path.join(directory, 'delivered.log')
      const script = path.join(directory, 'notify.sh')
      yield* fs.writeFileString(script, `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(log)}\n`)
      yield* fs.chmod(script, 0o755)

      const deliver = deliverDesktopNotification({ command: script })
      assert.isTrue(yield* deliver(item(), 'Glass'))
      assert.isTrue(yield* deliver(item({ id: 'item-2' }), null))

      const lines = (yield* fs.readFileString(log)).trim().split('\n')
      const loud = lines[1] ?? ''
      const silent = lines[3] ?? ''
      assert.include(loud, 'with title "Approval needed: ship"')
      assert.isTrue(loud.endsWith(' sound name "Glass"'))
      assert.include(silent, 'with title "Approval needed: ship"')
      assert.notInclude(silent, 'sound name')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )

  it.effect('is off by default and contributes a delivery tap only when enabled', () =>
    Effect.gen(function* () {
      const off = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), inboxPlugin, desktopNotificationsPlugin()])
      const offPlan = yield* off.explain(notificationsDeliver)
      assert.isFalse(offPlan.steps.some(step => step.contribution === 'desktop-notifications/desktop'))

      const on = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), inboxPlugin, desktopNotificationsPlugin({ enabled: true })])
      const onPlan = yield* on.explain(notificationsDeliver)
      assert.isTrue(onPlan.steps.some(step => step.contribution === 'desktop-notifications/desktop'))
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )
})
