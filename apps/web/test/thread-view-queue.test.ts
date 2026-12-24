import type { Command } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage } from '@notrecode/threads/contracts'
import { openThread, SteerAnswer, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'

/**
 * A message with pictures sent while a turn runs (plans/work/claude-runtime.md S6): the whole message goes to the
 * thread's queue, its pictures and their `@ImageN` names with it. The composer empties at the press and a refused queue
 * puts the words and pictures back. Nothing is refused and nothing is dropped.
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

/** The `seq`th queued message once Send all put it in the thread: posted under its row's id. */
const posted = (seq: number): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: `message ${seq}` }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `q${seq}`,
  at: seq,
})

describe('a message with pictures sent while a turn runs', () => {
  it('Enter and Now steer the whole message with its pictures into the running turn, under one sender id', () => {
    const cases = [
      [ThreadViewMessage.Submitted({ correlationId: 'press-1' }), 'next-step'],
      [ThreadViewMessage.SubmittedNow(), 'now'],
    ] as const
    for (const [message, mode] of cases) {
      const step = send(running(), message)
      assert.strictEqual(step.model.error, '', `${message._tag} is not refused`)
      assert.strictEqual(step.commands[0]?.name, 'SteerTurn', `${message._tag} steers`)
      assert.deepInclude(argsOf(step.commands[0]), {
        runId: 'run-1',
        threadId: 't1',
        text: 'what is wrong in @Image1',
        files: [picture],
        mode,
      })
    }
    assert.deepInclude(argsOf(send(running(), ThreadViewMessage.Submitted({ correlationId: 'press-1' })).commands[0]), { correlationId: 'press-1' })
  })

  it('Queue still queues the whole message with its pictures', () => {
    const step = send(running(), ThreadViewMessage.SubmittedQueue())
    assert.strictEqual(step.model.error, '', 'SubmittedQueue is not refused')
    assert.strictEqual(step.commands[0]?.name, 'QueueTurn', 'SubmittedQueue queues')
    assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text: 'what is wrong in @Image1', files: [picture], place: null })
  })

  it('empties the composer at the press, steers once, and settles without touching what was typed since', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    assert.strictEqual(sending.model.draft, '', 'the press empties the field')
    assert.lengthOf(sending.model.pending, 0, 'and its pictures')
    // A second press while the first is out sends nothing more.
    assert.lengthOf(send(sending.model, ThreadViewMessage.Submitted({})).commands, 0)
    const typed = send(sending.model, ThreadViewMessage.UpdatedDraft({ value: 'next one' }))
    const steered = send(typed.model, ThreadViewMessage.Steered({ runId: 'run-1', delivered: 'next-step', messageId: 'm1', mode: 'next-step' }))
    assert.strictEqual(steered.model.draft, 'next one', 'what was typed since the press stays')
    assert.lengthOf(steered.model.pending, 0)
  })

  it('a steer the runtime queued instead settles like the queue: clears the draft and reads it again', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    const queued = send(sending.model, ThreadViewMessage.Steered({ runId: 'run-1', delivered: 'queued', messageId: '', mode: 'next-step' }))
    assert.strictEqual(queued.model.draft, '')
    assert.lengthOf(queued.model.pending, 0)
    assert.strictEqual(queued.model.queued, sending.model.queued + 1, 'the dock reads the queue again')
  })

  // Owner 2026-12-15: on a thread whose external turn had ended with subagents still running, Enter showed nothing,
  // then the message posted while its words stayed in the composer until `agent.queue.add` answered, long after.
  it('a text-only queue or steer press empties the field at once, ignores repeated presses, and clears it once', () => {
    const typedOnly: ThreadViewModel = { ...running(), draft: 'check the subagents', pending: [] }
    for (const press of [ThreadViewMessage.SubmittedQueue(), ThreadViewMessage.Submitted({}), ThreadViewMessage.SubmittedNow()]) {
      const first = send(typedOnly, press)
      assert.strictEqual(first.model.draft, '', `${press._tag} empties the field before the server answers`)
      assert.lengthOf(first.commands, 1, `${press._tag} sends once`)
      const again = send(send(first.model, press).model, press)
      assert.lengthOf(again.commands, 0, `a repeated ${press._tag} sends nothing more`)
      const answered = send(
        again.model,
        first.commands[0]?.name === 'QueueTurn'
          ? ThreadViewMessage.QueuedMessage({})
          : ThreadViewMessage.Steered({ runId: 'run-1', delivered: 'next-step', messageId: 'm9', mode: 'next-step' }),
      )
      assert.strictEqual(answered.model.draft, '', `${press._tag}: the answer brings nothing back`)
      assert.isNull(answered.model.sending)
    }
  })

  it('a queued draft is a pending row of the queue card from the press until the card read its stored row', () => {
    const typedOnly: ThreadViewModel = { ...running(), draft: 'check the subagents', pending: [] }
    const pressed = send(typedOnly, ThreadViewMessage.SubmittedQueue())
    assert.deepStrictEqual(pressed.model.queuing, [{ text: 'check the subagents', files: [], settled: false }], 'shown at the press')
    const answered = send(pressed.model, ThreadViewMessage.QueuedMessage({}))
    assert.deepStrictEqual(answered.model.queuing, [{ text: 'check the subagents', files: [], settled: true }], 'kept until the card read it')
    assert.deepStrictEqual(send(answered.model, ThreadViewMessage.ReadQueue()).model.queuing, [], 'the stored row takes its place')

    const refused = send(pressed.model, ThreadViewMessage.SteerFailed({ message: 'Could not queue it: the queue is offline' }))
    assert.deepStrictEqual(refused.model.queuing, [], 'a refused draft leaves the card')
    assert.strictEqual(refused.model.draft, 'check the subagents', 'and goes back into the composer')
  })

  // Owner 2026-12-16: under host load a queue press that landed while the previous press was still unanswered was
  // dropped or lost its pending row, so the words looked sent while the server's queue row said Sending….
  it('a queue press while the last send is unanswered queues its own message, shows its pending row, and leaves the send’s ack alone', () => {
    const first: ThreadViewModel = { ...running(), draft: 'first', pending: [] }
    const pressed = send(first, ThreadViewMessage.SubmittedQueue())
    assert.strictEqual(pressed.commands[0]?.name, 'QueueTurn')
    const typed = send(pressed.model, ThreadViewMessage.UpdatedDraft({ value: 'second' })).model
    const second = send(typed, ThreadViewMessage.SubmittedQueue())
    assert.strictEqual(second.commands[0]?.name, 'QueueTurn', 'the press is queued, not dropped')
    assert.deepInclude(argsOf(second.commands[0]), { threadId: 't1', text: 'second', files: [], whileSending: true })
    assert.strictEqual(second.model.draft, '', 'only its own words leave the field')
    assert.deepStrictEqual(
      second.model.queuing.map(entry => [entry.text, entry.settled]),
      [
        ['first', false],
        ['second', false],
      ],
      'both presses show as pending rows',
    )
    assert.deepInclude(second.model.sending, { draft: 'first' }, 'the first press keeps its own ack')

    const firstAnswered = send(second.model, ThreadViewMessage.QueuedMessage({ text: 'first' }))
    assert.isNull(firstAnswered.model.sending)
    assert.deepStrictEqual(
      firstAnswered.model.queuing.map(entry => [entry.text, entry.settled]),
      [
        ['first', true],
        ['second', false],
      ],
      'its answer settles its row alone',
    )
    assert.strictEqual(firstAnswered.model.queued, second.model.queued + 1)

    const secondAnswered = send(firstAnswered.model, ThreadViewMessage.QueuedMore({ text: 'second' }))
    assert.deepStrictEqual(
      secondAnswered.model.queuing.map(entry => [entry.text, entry.settled]),
      [
        ['first', true],
        ['second', true],
      ],
    )
    assert.strictEqual(secondAnswered.model.queued, firstAnswered.model.queued + 1)
    assert.deepStrictEqual(send(secondAnswered.model, ThreadViewMessage.ReadQueue()).model.queuing, [], 'the stored rows take their place')

    const refused = send(
      second.model,
      ThreadViewMessage.QueuedMoreFailed({ message: 'Could not queue it: Disconnected', text: 'second', files: [], place: null }),
    )
    assert.deepStrictEqual(
      refused.model.queuing.map(entry => entry.text),
      ['first'],
      'a refused press leaves only its own pending row out',
    )
    assert.strictEqual(refused.model.draft, 'second', 'its words come back to the composer')
    assert.deepInclude(refused.model.sending, { draft: 'first' }, 'the send in flight keeps its ack')
  })

  it('a refused steer puts the draft and its picture back, with the reason', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    const refused = send(sending.model, ThreadViewMessage.SteerFailed({ message: 'Could not steer it: the turn ended' }))
    assert.strictEqual(refused.model.draft, 'what is wrong in @Image1 ')
    assert.deepStrictEqual(refused.model.pending, [picture])
    assert.include(refused.model.error, 'the turn ended')
    assert.lengthOf(send(refused.model, ThreadViewMessage.Submitted({})).commands, 1, 'and the next press sends again')
  })

  // Owner 2026-12-12: editing a queued message brought back "@Image1" as plain words, its picture gone.
  it('an edited queued message comes back with its pictures, renamed when the draft already uses their names', () => {
    const idle = { ...openThread(ThreadViewPart.init().model, 't1', 'Pictures', undefined), draft: '', pending: [] }
    const back = send(idle, ThreadViewMessage.RestoredQueued({ text: 'what is wrong in @Image1', files: [picture], place: null }))
    assert.strictEqual(back.model.draft, 'what is wrong in @Image1')
    assert.deepStrictEqual(back.model.pending, [picture])

    const busyDraft = { ...idle, draft: 'look at @Image1 ', pending: [{ ...picture, name: 'other.png' }] }
    const merged = send(busyDraft, ThreadViewMessage.RestoredQueued({ text: 'what is wrong in @Image1', files: [picture], place: null }))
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
    const annotated: ThreadViewModel = { ...running(), draft: '', pending: [], sendable: [{ threadId: 't1', item: 'annotations', ids: ['a1'] }] }
    for (const message of [ThreadViewMessage.Submitted({}), ThreadViewMessage.SubmittedNow(), ThreadViewMessage.SubmittedQueue()]) {
      const step = send(annotated, message)
      assert.strictEqual(step.commands[0]?.name, 'QueueTurn', `${message._tag} queues the annotations`)
      assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text: '', files: [], annotations: ['a1'] })
    }
  })

  // Owner 2026-12-24: a message sent while a turn ran left its annotations in the composer, and went without them.
  it('words sent while a turn runs take the annotations with them, out of the composer at the press', () => {
    const annotated: ThreadViewModel = {
      ...running(),
      draft: 'look at these',
      pending: [],
      sendable: [
        { threadId: 't1', item: 'annotations', ids: ['a1', 'a2'] },
        { threadId: 't2', item: 'annotations', ids: ['b1'] },
      ],
    }
    for (const [message, name] of [
      [ThreadViewMessage.Submitted({}), 'SteerTurn'],
      [ThreadViewMessage.SubmittedNow(), 'SteerTurn'],
      [ThreadViewMessage.SubmittedQueue(), 'QueueTurn'],
    ] as const) {
      const step = send(annotated, message)
      assert.strictEqual(step.commands[0]?.name, name)
      assert.deepInclude(argsOf(step.commands[0]), { text: 'look at these', annotations: ['a1', 'a2'] })
      assert.deepStrictEqual(
        step.model.sendable.map(entry => entry.threadId),
        ['t2'],
        `${message._tag} leaves only another thread's`,
      )
    }
  })

  it('annotations made while the last send is unanswered go with the next press, alone or with words', () => {
    const pressed = send({ ...running(), draft: 'first', pending: [] }, ThreadViewMessage.SubmittedQueue()).model
    const annotated: ThreadViewModel = { ...pressed, sendable: [{ threadId: 't1', item: 'annotations', ids: ['a1'] }] }
    for (const text of ['', 'second']) {
      const step = send({ ...annotated, draft: text }, ThreadViewMessage.SubmittedQueue())
      assert.strictEqual(step.commands[0]?.name, 'QueueTurn')
      assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text, annotations: ['a1'], whileSending: true })
      assert.deepStrictEqual(step.model.sendable, [])
    }
  })

  // dshfiles: Cmd/Ctrl+Enter on an empty draft over a running turn steers every queued message into it.
  it('Cmd+Enter on an empty draft steers the whole queue into the running turn', () => {
    const empty: ThreadViewModel = { ...running(), draft: '', pending: [] }
    const step = send(empty, ThreadViewMessage.SubmittedNow())
    assert.strictEqual(step.commands[0]?.name, 'SteerQueued')
    assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1' })
    assert.strictEqual(step.model.sendingAll, 'sending', 'every row says it goes in the same update')
    assert.lengthOf(send(step.model, ThreadViewMessage.SubmittedNow()).commands, 0, 'a second press sends nothing twice')
    assert.lengthOf(send(step.model, ThreadViewMessage.SentAllQueued()).commands, 0, 'nor does the button after the shortcut')
    assert.lengthOf(send({ ...empty, busy: false, runId: '' }, ThreadViewMessage.SubmittedNow()).commands, 0, 'nothing runs: nothing to steer into')
  })
  it('the answer to Send all makes the turn read the first message, and says on its row why one stayed', () => {
    const pressed = send({ ...running(), draft: '', pending: [] }, ThreadViewMessage.SentAllQueued()).model
    const answered = send(
      pressed,
      ThreadViewMessage.AllQueuedSent({
        sent: [
          { id: 'q1', posted: 'm1' },
          { id: 'q2', posted: 'm2' },
        ],
        stopped: { id: 'q3', reason: 'the turn takes no pictures' },
        error: '',
      }),
    )
    assert.isNull(answered.model.sendingAll)
    assert.strictEqual(answered.model.queued, pressed.queued + 1, 'the card reads the queue again')
    assert.strictEqual(answered.model.steers.q1?.taking, 'sending', 'a sent row says so until that read')
    assert.strictEqual(answered.model.steers.q3?.refused, 'Still queued: the turn takes no pictures')
    // Taking the second one would put it in front of the first.
    assert.deepInclude(argsOf(answered.commands.find(command => command.name === 'TakeSteer')), { messageId: 'm1' })
    assert.isUndefined(answered.model.steers.m2?.taking)

    // Seen on the built-in agent: the first message said in red that it waits, and the others "Sending…" for the whole step.
    const messages = [posted(1), posted(2)]
    const waits = send({ ...answered.model, messages }, SteerAnswer.shown('m1', { delivered: false, reason: 'turn-end' }, true)).model
    const lines = ThreadViewPart.rows(waits).flatMap(row => (row._tag === 'User' ? [row.steer] : []))
    assert.deepStrictEqual(lines, [
      { state: 'queued', mode: 'next-step' },
      { state: 'queued', mode: 'next-step' },
    ])

    const refused = send(pressed, ThreadViewMessage.AllQueuedSent({ sent: [], stopped: null, error: 'Disconnected' })).model
    assert.isNull(refused.sendingAll)
    assert.include(refused.error, 'Disconnected')

    const elsewhere = openThread(pressed, 't2', 'Another thread', undefined)
    const late = send(elsewhere, ThreadViewMessage.AllQueuedSent({ sent: [{ id: 'q1', posted: 'm1' }], stopped: null, error: '' }))
    assert.isUndefined(late.model.steers.m1, 'an answer that comes after another thread was opened changes nothing there')
    assert.lengthOf(late.commands, 0)
  })

  // Owner 2026-12-23: an edited message "should use the position where it was before the edits", not the end of the queue.
  it('an edited message is queued again where it stood, also after a failed press, and a new one goes last', () => {
    const empty: ThreadViewModel = { ...running(), draft: '', pending: [] }
    const editing = send(empty, ThreadViewMessage.RestoredQueued({ text: 'second', files: [], place: 7 })).model
    const typed = send(editing, ThreadViewMessage.ComposerTyped({ value: 'second, better' })).model
    const queued = send(typed, ThreadViewMessage.SubmittedQueue())
    assert.deepInclude(argsOf(queued.commands[0]), { text: 'second, better', place: 7 })
    assert.isNull(queued.model.queuePlace, 'the next draft is a new message')

    const failed = send(queued.model, ThreadViewMessage.SteerFailed({ message: 'Could not queue it: Disconnected', text: 'second, better' })).model
    assert.deepInclude(argsOf(send(failed, ThreadViewMessage.SubmittedQueue()).commands[0]), { place: 7 })

    const cleared = send(send(editing, ThreadViewMessage.ComposerTyped({ value: '' })).model, ThreadViewMessage.ComposerTyped({ value: 'new' })).model
    assert.deepInclude(argsOf(send(cleared, ThreadViewMessage.SubmittedQueue()).commands[0]), { text: 'new', place: null })

    const both = send(editing, ThreadViewMessage.RestoredQueued({ text: 'first', files: [], place: 3 })).model
    assert.strictEqual(both.queuePlace, 3, 'two edited messages in one draft take the place nearer the front')
  })
})
