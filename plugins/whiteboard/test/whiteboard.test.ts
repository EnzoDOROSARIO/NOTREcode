import { assert, describe, it } from '@effect/vitest'
import { localParticipant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Exit, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import {
  whiteboardCreate,
  whiteboardDraw,
  whiteboardExport,
  whiteboardList,
  whiteboardRead,
  whiteboardRemove,
  whiteboardRestore,
  whiteboardUpdate,
} from '../src/contracts.ts'
import { whiteboardPlugin } from '../src/index.ts'
import { database, databaseAt, withDatabaseFile } from './harness.ts'

const inThread = (thread: string, project: string) => withInvocation({ participant: localParticipant, scope: { project, thread }, correlationId: 'test' })

const failureTag = <A, E extends { readonly _tag: string }>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? exit.cause.reasons.flatMap(reason => (reason._tag === 'Fail' ? [reason.error._tag] : [])) : []

describe('whiteboard', () => {
  it.effect('stores boards per thread and project, lists the caller scope, and refuses a stale write', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([whiteboardPlugin()])
      const threadBoard = yield* kernel.invoke(whiteboardCreate, { title: 'Auth flow' }).pipe(inThread('t1', 'p1'))
      assert.deepStrictEqual([threadBoard.project, threadBoard.thread, threadBoard.revision], ['p1', 't1', 1])
      const projectBoard = yield* kernel.invoke(whiteboardCreate, { title: 'Architecture', project: 'p1' }).pipe(inThread('t2', 'p1'))
      yield* kernel.invoke(whiteboardCreate, { title: 'Elsewhere', project: 'p2' })

      const fromT1 = yield* kernel.invoke(whiteboardList, {}).pipe(inThread('t1', 'p1'))
      assert.deepStrictEqual(
        fromT1.boards.map(board => board.title),
        ['Auth flow'],
        't2 created its board in its own thread, so t1 sees only its own',
      )
      const projectOnly = yield* kernel.invoke(whiteboardCreate, { title: 'Roadmap', project: 'p1' })
      assert.strictEqual(projectOnly.thread, null)
      const again = yield* kernel.invoke(whiteboardList, {}).pipe(inThread('t1', 'p1'))
      assert.deepStrictEqual(again.boards.map(board => board.title).toSorted(), ['Auth flow', 'Roadmap'], 'a project-wide board shows in every thread')
      assert.strictEqual((yield* kernel.invoke(whiteboardList, { project: 'p1' })).boards.length, 3)
      assert.strictEqual(projectBoard.thread, 't2')

      yield* TestClock.setTime(2_000)
      const renamed = yield* kernel.invoke(whiteboardUpdate, { boardId: threadBoard.id, expectedRevision: 1, title: 'Login flow' })
      assert.deepStrictEqual([renamed.title, renamed.revision, renamed.updatedAt], ['Login flow', 2, 2_000])
      const staleWrite = yield* Effect.exit(kernel.invoke(whiteboardUpdate, { boardId: threadBoard.id, expectedRevision: 1, title: 'Lost' }))
      assert.deepStrictEqual(failureTag(staleWrite), ['StaleBoardRevision'])
      assert.strictEqual((yield* kernel.invoke(whiteboardRead, { boardId: threadBoard.id })).board.title, 'Login flow')
    }).pipe(Effect.provide(database)),
  )

  it.effect('draws boxes, labels and bound arrows as Excalidraw elements an agent can read back', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([whiteboardPlugin()])
      const board = yield* kernel.invoke(whiteboardCreate, { title: 'Pipeline', project: 'p1' })
      const drawn = yield* kernel.invoke(whiteboardDraw, {
        boardId: board.id,
        expectedRevision: 1,
        shapes: [
          { kind: 'rectangle', id: 'client', text: 'Client' },
          { kind: 'diamond', id: 'kernel', text: 'Kernel' },
          { kind: 'arrow', from: 'client', to: 'kernel', text: 'invoke' },
          { kind: 'text', x: 0, y: 200, text: 'Every call is an operation' },
        ],
      })
      assert.deepStrictEqual(drawn.ids.slice(0, 2), ['client', 'kernel'])
      assert.strictEqual(drawn.board.revision, 2)

      const read = yield* kernel.invoke(whiteboardRead, { boardId: board.id })
      assert.deepStrictEqual(read.texts, ['Client', 'Kernel', 'invoke', 'Every call is an operation'])
      const byId = new Map(read.scene.elements.map(element => [element['id'], element]))
      const client = byId.get('client')
      const kernelBox = byId.get('kernel')
      const arrow = byId.get(drawn.ids[2])
      assert.isDefined(client)
      assert.isDefined(kernelBox)
      assert.isDefined(arrow)
      assert.isTrue(Number(kernelBox?.['x']) > Number(client?.['x']) + Number(client?.['width']), 'boxes without x line up left to right')
      assert.deepStrictEqual(arrow?.['startBinding'], { elementId: 'client', focus: 0, gap: 4 })
      assert.deepStrictEqual(arrow?.['endBinding'], { elementId: 'kernel', focus: 0, gap: 4 })
      const boundIds = (element: typeof client) => (Array.isArray(element?.['boundElements']) ? element['boundElements'] : [])
      assert.deepInclude(boundIds(client), { id: drawn.ids[2], type: 'arrow' }, 'the box knows its arrow, so moving it drags the arrow')
      assert.strictEqual(boundIds(client).filter(bound => typeof bound === 'object' && bound !== null && 'type' in bound && bound.type === 'text').length, 1)

      const unknown = yield* Effect.exit(kernel.invoke(whiteboardDraw, { boardId: board.id, shapes: [{ kind: 'arrow', from: 'nowhere', to: { x: 1, y: 1 } }] }))
      assert.deepStrictEqual(failureTag(unknown), ['BoardInputInvalid'])
      const duplicate = yield* Effect.exit(kernel.invoke(whiteboardDraw, { boardId: board.id, shapes: [{ kind: 'ellipse', id: 'client' }] }))
      assert.deepStrictEqual(failureTag(duplicate), ['BoardInputInvalid'])
    }).pipe(Effect.provide(database)),
  )

  it.effect('exports SVG and PNG on the server', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([whiteboardPlugin()])
      const board = yield* kernel.invoke(whiteboardCreate, {
        title: 'Export',
        shapes: [
          { kind: 'rectangle', id: 'a', x: 0, y: 0, text: 'A & <B>' },
          { kind: 'ellipse', id: 'b', x: 300, y: 0 },
          { kind: 'arrow', from: 'a', to: 'b' },
        ],
      })
      const svg = yield* kernel.invoke(whiteboardExport, { boardId: board.id, format: 'svg' })
      assert.strictEqual(svg.mimeType, 'image/svg+xml')
      assert.include(svg.data, '<rect')
      assert.include(svg.data, '<ellipse')
      assert.include(svg.data, 'A &amp; &lt;B&gt;')
      assert.strictEqual(svg.width, 520, '480 px of drawing plus a 20 px margin on each side')

      const png = yield* kernel.invoke(whiteboardExport, { boardId: board.id, format: 'png', scale: 2 })
      assert.strictEqual(png.mimeType, 'image/png')
      assert.strictEqual(png.width, 1040)
      assert.isTrue(png.data.startsWith('iVBORw0KGgo'), 'base64 of the PNG signature')
    }).pipe(Effect.provide(database)),
  )

  it.effect('soft-deletes and restores with the scene intact, and refuses edits while deleted', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([whiteboardPlugin()])
      const board = yield* kernel.invoke(whiteboardCreate, { title: 'Scratch', project: 'p', shapes: [{ kind: 'text', text: 'keep me' }] })
      const removed = yield* kernel.invoke(whiteboardRemove, { boardId: board.id, confirm: true })
      assert.isNotNull(removed.deletedAt)
      assert.deepStrictEqual((yield* kernel.invoke(whiteboardList, { project: 'p' })).boards, [])
      assert.strictEqual((yield* kernel.invoke(whiteboardList, { project: 'p', includeDeleted: true })).boards.length, 1)
      const blocked = yield* Effect.exit(kernel.invoke(whiteboardDraw, { boardId: board.id, shapes: [{ kind: 'text', text: 'x' }] }))
      assert.deepStrictEqual(failureTag(blocked), ['BoardDeleted'])
      const restored = yield* kernel.invoke(whiteboardRestore, { boardId: board.id })
      assert.isNull(restored.deletedAt)
      assert.deepStrictEqual((yield* kernel.invoke(whiteboardRead, { boardId: board.id })).texts, ['keep me'])
    }).pipe(Effect.provide(database)),
  )

  it.effect('refuses a scene over the configured size and keeps the stored one', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([whiteboardPlugin({ maxSceneBytes: 64 * 1024 })])
      const board = yield* kernel.invoke(whiteboardCreate, { title: 'Big' })
      const big = Array.from({ length: 400 }, (_, index) => ({ id: `e${String(index)}`, type: 'text', text: 'x'.repeat(200) }))
      const exit = yield* Effect.exit(kernel.invoke(whiteboardUpdate, { boardId: board.id, expectedRevision: 1, elements: big }))
      assert.deepStrictEqual(failureTag(exit), ['BoardInputInvalid'])
      assert.strictEqual((yield* kernel.invoke(whiteboardRead, { boardId: board.id })).board.revision, 1)
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps boards across a restart', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        const created = yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([whiteboardPlugin()])
          return yield* kernel.invoke(whiteboardCreate, { title: 'Durable', project: 'p', shapes: [{ kind: 'rectangle', text: 'box' }] })
        }).pipe(Effect.provide(databaseAt(filename)))
        const read = yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([whiteboardPlugin()])
          return yield* kernel.invoke(whiteboardRead, { boardId: created.id })
        }).pipe(Effect.provide(databaseAt(filename)))
        assert.deepStrictEqual(read.texts, ['box'])
      }),
    ),
  )

  it('offers every unary verb as an agent tool with a JSON Schema input', () => {
    for (const operation of [
      whiteboardList,
      whiteboardRead,
      whiteboardCreate,
      whiteboardUpdate,
      whiteboardDraw,
      whiteboardExport,
      whiteboardRemove,
      whiteboardRestore,
    ]) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isObject(document.schema, operation.id)
    }
  })
})
