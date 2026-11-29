import { assert, describe, it } from '@effect/vitest'
import { dropOpen, dropSend } from '@maocode/drop'
import type { Invocation, KernelShape } from '@maocode/kernel'
import { withInvocation } from '@maocode/kernel'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { activityPlugin } from '../../activity/src/plugin.ts'
import { activityList } from '../../activity/src/contracts.ts'
import { bob, createThread, dropKernel, dropServices, root, setupMembers, shareThread } from './harness.ts'

const send = (kernel: KernelShape, who: Invocation, input: typeof dropSend.input.Type) => kernel.invoke(dropSend, input).pipe(withInvocation(who))
const open = (kernel: KernelShape, who: Invocation, id: string) => kernel.invoke(dropOpen, { id }).pipe(withInvocation(who))

const threadFor = (kernel: KernelShape) =>
  Effect.gen(function* () {
    yield* setupMembers(kernel)
    const thread = yield* createThread(kernel)
    yield* shareThread(kernel, root, thread.id, 'bob', ['read'])
    return thread.id
  })

describe('drop activity', () => {
  it.effect('the timeline shows a drop being sent and opened, with no text, note or filename in the entry', () =>
    Effect.gen(function* () {
      const kernel = yield* dropKernel({ extra: [activityPlugin({ kinds: ['drop'] })] })
      yield* TestClock.setTime(10_000)
      const thread = yield* threadFor(kernel)
      const text = 'meet at the pier at 9'
      const note = 'from the build'
      const sent = yield* send(kernel, root, { target: { kind: 'participant', thread, participant: 'bob' }, payload: { kind: 'text', text }, note })
      yield* open(kernel, bob, sent.drop.id)

      yield* TestClock.setTime(20_000)
      const listed = yield* kernel.invoke(activityList, { kinds: ['drop'] }).pipe(withInvocation(root))
      // A local participant target records the send and its delivery on the spot, then the open.
      assert.deepStrictEqual(listed.kinds, [{ kind: 'drop', state: 'ok', count: 3, message: null }])
      assert.lengthOf(listed.entries, 3)
      assert.isTrue(listed.entries.every(entry => entry.kind === 'drop'))
      assert.strictEqual(new Set(listed.entries.map(entry => entry.id)).size, 3, 'one entry per transition')
      const titles = listed.entries.map(entry => entry.title)
      for (const transition of ['sent', 'delivered', 'opened'])
        assert.isTrue(
          titles.some(title => title.includes(transition)),
          `the ${transition} is in the timeline: ${titles.join(', ')}`,
        )
      // Metadata only: the payload, the note and the drop id's payload columns never reach an activity row.
      const printed = JSON.stringify(listed)
      assert.notInclude(printed, text)
      assert.notInclude(printed, note)
      assert.notInclude(printed, 'pier')
    }).pipe(Effect.provide(dropServices())),
  )
})
