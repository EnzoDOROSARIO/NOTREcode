import type { Command } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { openThread, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '../src/web/shell/thread/thread-view-part.ts'

/**
 * A message with pictures sent while a turn runs (plans/work/claude-runtime.md S6): a steer carries text only, so the
 * whole message goes to the thread's queue, its pictures and their `@ImageN` names with it, and the draft and its
 * pictures clear only once the queue answered. Nothing is refused and nothing is dropped.
 */

const argsOf = (command: Command.Command<unknown, unknown> | undefined) => (command === undefined || command._tag === 'Interrupt' ? undefined : command.args)

const send = (model: ThreadViewModel, message: ThreadViewMessage) => ThreadViewPart.update(model, message)

const picture = { name: 'shot.png', mediaType: 'image/png', size: 70, dataUrl: 'data:image/png;base64,AAAA', imageRef: '@Image1' }

/** A thread whose turn runs, with a draft naming one pasted picture. */
const running = (): ThreadViewModel => ({
  ...openThread(ThreadViewPart.init().model, 't1', 'Pictures', undefined),
  busy: true,
  runId: 'run-1',
  draft: 'what is wrong in @Image1 ',
  pending: [picture],
})

describe('a message with pictures sent while a turn runs', () => {
  it('Enter, Now and Queue each queue the whole message with its pictures, under one sender id', () => {
    for (const message of [ThreadViewMessage.Submitted({ correlationId: 'press-1' }), ThreadViewMessage.SubmittedNow(), ThreadViewMessage.SubmittedQueue()]) {
      const step = send(running(), message)
      assert.strictEqual(step.model.error, '', `${message._tag} is not refused`)
      assert.strictEqual(step.commands[0]?.name, 'QueueTurn', `${message._tag} queues`)
      assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text: 'what is wrong in @Image1', files: [picture] })
    }
    assert.deepInclude(argsOf(send(running(), ThreadViewMessage.Submitted({ correlationId: 'press-1' })).commands[0]), { correlationId: 'press-1' })
  })

  it('keeps the draft and its picture until the queue answered, then clears both', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    assert.strictEqual(sending.model.draft, 'what is wrong in @Image1 ', 'nothing is cleared before the server saved it')
    assert.lengthOf(sending.model.pending, 1)
    // A second press while the first is out sends nothing more.
    assert.lengthOf(send(sending.model, ThreadViewMessage.Submitted({})).commands, 0)
    const queued = send(sending.model, ThreadViewMessage.QueuedMessage())
    assert.strictEqual(queued.model.draft, '')
    assert.lengthOf(queued.model.pending, 0)
    assert.strictEqual(queued.model.queued, sending.model.queued + 1, 'the dock reads the queue again')
  })

  it('a refused queue keeps the draft and its picture, with the reason', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    const refused = send(sending.model, ThreadViewMessage.SteerFailed({ message: 'Could not queue it: the queue is offline' }))
    assert.strictEqual(refused.model.draft, 'what is wrong in @Image1 ')
    assert.lengthOf(refused.model.pending, 1)
    assert.include(refused.model.error, 'the queue is offline')
  })

  // Owner 2026-12-12: editing a queued message brought back "@Image1" as plain words, its picture gone.
  it('an edited queued message comes back with its pictures, renamed when the draft already uses their names', () => {
    const idle = { ...openThread(ThreadViewPart.init().model, 't1', 'Pictures', undefined), draft: '', pending: [] }
    const back = send(idle, ThreadViewMessage.RestoredQueued({ text: 'what is wrong in @Image1', files: [picture] }))
    assert.strictEqual(back.model.draft, 'what is wrong in @Image1')
    assert.deepStrictEqual(back.model.pending, [picture])

    const busyDraft = { ...idle, draft: 'look at @Image1 ', pending: [{ ...picture, name: 'other.png' }] }
    const merged = send(busyDraft, ThreadViewMessage.RestoredQueued({ text: 'what is wrong in @Image1', files: [picture] }))
    assert.strictEqual(merged.model.draft, 'look at @Image1\n\nwhat is wrong in @Image2')
    assert.deepStrictEqual(
      merged.model.pending.map(file => [file.name, file.imageRef]),
      [
        ['other.png', '@Image1'],
        ['shot.png', '@Image2'],
      ],
    )
  })

  it("a queued message's pictures open in the gallery, their thumbnails read", () => {
    const idle = openThread(ThreadViewPart.init().model, 't1', 'Pictures', undefined)
    const images = [
      { uri: 'artifact:2', name: 'b.png' },
      { uri: 'artifact:1', name: 'a.png' },
    ]
    const step = send(idle, ThreadViewMessage.OpenedQueuedImages({ images }))
    assert.strictEqual(step.model.gallery, 'artifact:2', 'the gallery opens on the picture asked for')
    assert.deepStrictEqual(step.model.queuedImages, images)
    assert.deepStrictEqual(
      step.commands.filter(command => command.name === 'LoadThumb').map(command => argsOf(command)),
      [
        { uri: 'artifact:2', threadId: 't1' },
        { uri: 'artifact:1', threadId: 't1' },
      ],
    )
  })

  // Owner 2026-12-14: a draft of one annotation and no words could not be queued while a turn ran.
  it('a draft of annotations alone is queued while a turn runs, by Enter, Now and the queue button', () => {
    const annotated: ThreadViewModel = { ...running(), draft: '', pending: [], sendable: [{ threadId: 't1', item: 'annotations', count: 1 }] }
    for (const message of [ThreadViewMessage.Submitted({}), ThreadViewMessage.SubmittedNow(), ThreadViewMessage.SubmittedQueue()]) {
      const step = send(annotated, message)
      assert.strictEqual(step.commands[0]?.name, 'QueueTurn', `${message._tag} queues the annotations`)
      assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text: '', files: [] })
    }
  })

  // dshfiles: Cmd/Ctrl+Enter on an empty draft over a running turn steers every queued message into it.
  it('Cmd+Enter on an empty draft steers the whole queue into the running turn', () => {
    const empty: ThreadViewModel = { ...running(), draft: '', pending: [] }
    const step = send(empty, ThreadViewMessage.SubmittedNow())
    assert.strictEqual(step.commands[0]?.name, 'SteerQueued')
    assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1' })
    assert.lengthOf(send({ ...empty, busy: false, runId: '' }, ThreadViewMessage.SubmittedNow()).commands, 0, 'nothing runs: nothing to steer into')
  })
})
