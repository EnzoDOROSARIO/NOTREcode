import { assert, describe, it } from '@effect/vitest'
import { EventBus, EventBuses } from '@notrecode/events-bus'
import { localParticipant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { SharedPanelRefused, sharedPanelsSet } from '@notrecode/runtime-contracts/shared-panel-feed'
import { sharedPanelsPlugin } from '@notrecode/shared-panels'
import { Effect, Exit, type Schema } from 'effect'
import { whiteboardCreate, whiteboardDraw, whiteboardOpen, whiteboardRead, whiteboardUpdate } from '../src/contracts.ts'
import { whiteboardPlugin } from '../src/index.ts'
import { database } from './harness.ts'

const inThread = withInvocation({ participant: localParticipant, scope: { project: 'p1', thread: 't1' }, correlationId: 'test' })

const start = (withPanels = true) =>
  Effect.gen(function* () {
    const bus = yield* EventBuses.inProcess()
    return yield* makeKernel(withPanels ? [sharedPanelsPlugin(), whiteboardPlugin()] : [whiteboardPlugin()]).pipe(Effect.provideService(EventBus, bus))
  })

/** A board made before boards were drawn together: two boxes and an arrow, and a background. */
const oldBoard = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const board = yield* kernel.invoke(whiteboardCreate, { title: 'Pipeline' }).pipe(inThread)
    const drawn = yield* kernel.invoke(whiteboardDraw, {
      boardId: board.id,
      shapes: [
        { kind: 'rectangle', id: 'start', text: 'Start' },
        { kind: 'rectangle', id: 'end', text: 'End' },
        { kind: 'arrow', from: 'start', to: 'end' },
      ],
    })
    return yield* kernel.invoke(whiteboardUpdate, { boardId: board.id, expectedRevision: drawn.board.revision, appState: { viewBackgroundColor: '#fdf6e3' } })
  })

const change = (kernel: KernelShape, boardId: string, key: string, value: Schema.Json, from: number) =>
  kernel
    .invoke(sharedPanelsSet, {
      thread: 't1',
      kind: 'whiteboard',
      id: boardId,
      changes: [{ key, value, from }],
      write: { client: 'laptop', count: from + 1 },
    })
    .pipe(withInvocation({ participant: localParticipant, scope: {}, correlationId: 'test' }))

const withoutPlace = (elements: ReadonlyArray<Record<string, Schema.Json>>) => elements.map(({ index: _index, ...rest }) => rest)

describe('an old board drawn together', () => {
  it.effect('is copied once when it is opened, reads the same after, and is closed to changes until then', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const board = yield* oldBoard(kernel)
      const before = yield* kernel.invoke(whiteboardRead, { boardId: board.id })

      const early = yield* Effect.flip(change(kernel, board.id, 'shape:start', { id: 'start' }, 0))
      assert.instanceOf(early, SharedPanelRefused)
      assert.strictEqual(early.reason, 'closed')

      // Two people open it at the same moment: one copy is made, and both draw on it.
      const [one, two] = yield* Effect.all([kernel.invoke(whiteboardOpen, { boardId: board.id }), kernel.invoke(whiteboardOpen, { boardId: board.id })], {
        concurrency: 'unbounded',
      })
      assert.deepStrictEqual([one.shared, two.shared, one.thread, one.notice], [true, true, 't1', null])

      const after = yield* kernel.invoke(whiteboardRead, { boardId: board.id })
      assert.deepStrictEqual(withoutPlace(after.scene.elements), withoutPlace(before.scene.elements))
      assert.deepStrictEqual(after.scene.appState, { viewBackgroundColor: '#fdf6e3' })
      assert.deepStrictEqual(after.texts, before.texts)
      const places = after.scene.elements.map(element => String(element['index']))
      assert.deepStrictEqual(places, places.toSorted(), 'each shape got a place, in the order the board drew them')

      // A shape changed from the revision it was copied at is taken, and what is read follows it.
      const start = after.scene.elements.find(element => element['id'] === 'start') ?? {}
      const moved = yield* change(kernel, board.id, 'shape:start', { ...start, x: 400 }, 1)
      assert.isTrue(moved.changes[0]?.saved)
      const read = yield* kernel.invoke(whiteboardRead, { boardId: board.id })
      assert.strictEqual(read.scene.elements.find(element => element['id'] === 'start')?.['x'], 400)

      // Copied again, nothing changes.
      assert.isTrue((yield* kernel.invoke(whiteboardOpen, { boardId: board.id })).shared)
      assert.strictEqual((yield* kernel.invoke(whiteboardRead, { boardId: board.id })).scene.elements.length, before.scene.elements.length)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('opens to look at only while drawing together cannot work, and its drawing stays where it was', () =>
    Effect.gen(function* () {
      const alone = yield* start(false)
      const board = yield* oldBoard(alone)
      const opened = yield* alone.invoke(whiteboardOpen, { boardId: board.id })
      assert.isFalse(opened.shared)
      assert.include(opened.notice ?? '', 'notre plugins enable shared-panels')

      const kernel = yield* start()
      const pictured = yield* oldBoard(kernel)
      yield* kernel.invoke(whiteboardUpdate, {
        boardId: pictured.id,
        expectedRevision: pictured.revision,
        files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,iVBORw0KGgo=' } },
      })
      const withPicture = yield* kernel.invoke(whiteboardOpen, { boardId: pictured.id })
      assert.isFalse(withPicture.shared)
      assert.include(withPicture.notice ?? '', 'notre plugins enable artifacts')
      assert.deepStrictEqual(Object.keys((yield* kernel.invoke(whiteboardRead, { boardId: pictured.id })).scene.files), ['f1'])

      // Not copied, it is still drawn on as before.
      const drawn = yield* Effect.exit(kernel.invoke(whiteboardDraw, { boardId: pictured.id, shapes: [{ kind: 'text', text: 'note' }] }))
      assert.isTrue(Exit.isSuccess(drawn))
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('stands for nothing under another owner than its own', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const board = yield* oldBoard(kernel)
      yield* kernel.invoke(whiteboardOpen, { boardId: board.id })
      const elsewhere = yield* Effect.flip(
        kernel
          .invoke(sharedPanelsSet, {
            project: 'p1',
            kind: 'whiteboard',
            id: board.id,
            changes: [{ key: 'view:background', value: '#000000' }],
            write: { client: 'laptop', count: 1 },
          })
          .pipe(withInvocation({ participant: localParticipant, scope: {}, correlationId: 'test' })),
      )
      assert.instanceOf(elsewhere, SharedPanelRefused)
      assert.strictEqual(elsewhere.reason, 'unknown-panel')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
