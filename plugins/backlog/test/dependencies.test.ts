import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Participant } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { toolsList } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema, type Scope } from 'effect'
import { backlogCreate, backlogGet, backlogList, backlogMove, backlogReady, backlogSplit, backlogStart, backlogUpdate } from '../src/contracts.ts'
import { as, scratch, session } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 20_000) // boots the local runtime

const alice: Participant = { id: 'agent:alice', kind: 'agent' }

describe('dependencies', () => {
  live('update refuses a self link, a missing target and a cycle, and stores a b: ref bare', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const a = yield* kernel.invoke(backlogCreate, { title: 'A', status: 'todo' })
          const b = yield* kernel.invoke(backlogCreate, { title: 'B', status: 'todo' })

          const self = yield* Effect.flip(kernel.invoke(backlogUpdate, { id: a.id, addLinks: [{ type: 'item', target: a.id, relation: 'depends-on' }] }))
          assert.strictEqual(self._tag, 'ItemInvalid')
          if (self._tag === 'ItemInvalid') assert.include(self.message, 'itself')

          const missing = yield* Effect.flip(kernel.invoke(backlogUpdate, { id: a.id, addLinks: [{ type: 'item', target: 'zzzz', relation: 'depends-on' }] }))
          assert.strictEqual(missing._tag, 'ItemInvalid')
          if (missing._tag === 'ItemInvalid') assert.include(missing.message, 'no item zzzz')

          const prefixed = yield* kernel.invoke(backlogUpdate, { id: a.id, addLinks: [{ type: 'item', target: `b:${b.id}`, relation: 'depends-on' }] })
          assert.deepStrictEqual(
            prefixed.links.map(link => [link.target, link.relation]),
            [[b.id, 'depends-on']],
            'a b: prefix is stored as the bare id',
          )

          const loop = yield* Effect.flip(kernel.invoke(backlogUpdate, { id: b.id, addLinks: [{ type: 'item', target: a.id, relation: 'depends-on' }] }))
          assert.strictEqual(loop._tag, 'ItemInvalid')
          if (loop._tag === 'ItemInvalid') {
            assert.include(loop.message, `b:${a.id}`)
            assert.include(loop.message, `b:${b.id}`)
            assert.include(loop.hint, 'removeLinks')
          }
          assert.deepStrictEqual((yield* kernel.invoke(backlogGet, { id: b.id })).item.links, [], 'the refused link was not stored')
        }),
      )
    }),
  )

  live('a dependency on an item the body already names is stored and holds the item back', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const blocker = yield* kernel.invoke(backlogCreate, { title: 'Blocker', status: 'todo' })
          const item = yield* kernel.invoke(backlogCreate, { title: 'Waits', body: `after b:${blocker.id}`, status: 'todo' })
          assert.deepStrictEqual(
            item.links.map(link => [link.target, link.relation]),
            [[blocker.id, 'related']],
            'the body alone only relates them',
          )

          const waits = yield* kernel.invoke(backlogUpdate, { id: item.id, addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }] })
          assert.deepStrictEqual(
            waits.links.map(link => [link.target, link.relation]),
            [[blocker.id, 'depends-on']],
          )
          assert.deepInclude((yield* kernel.invoke(backlogReady, { id: item.id }))[0], { ready: false, dependsOn: [blocker.id] })
        }),
      )
    }),
  )

  live('ready says why an item is not ready, answers for one item, refuses an unknown id and lists ready items first', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const blocker = yield* kernel.invoke(backlogCreate, { title: 'Blocker', status: 'todo' })
          const blocked = yield* kernel.invoke(backlogCreate, { title: 'Blocked', status: 'todo', priority: 'urgent' })
          yield* kernel.invoke(backlogUpdate, { id: blocked.id, addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }] })
          const readyItem = yield* kernel.invoke(backlogCreate, { title: 'Ready', status: 'todo', priority: 'low' })

          const all = yield* kernel.invoke(backlogReady, {})
          const blockedEntry = all.find(entry => entry.id === blocked.id)
          assert.deepInclude(blockedEntry, { ready: false, dependsOn: [blocker.id] })
          assert.deepStrictEqual(blockedEntry?.reasons, [{ _tag: 'BlockedBy', item: blocker.id, status: 'todo' }])
          assert.strictEqual(all[0]?.ready, true, 'ready items come first, whatever their priority')
          assert.deepInclude(
            all.find(entry => entry.id === readyItem.id),
            { ready: true, reasons: [] },
          )

          const one = yield* kernel.invoke(backlogReady, { id: `b:${blocked.id}` })
          assert.strictEqual(one.length, 1)
          assert.strictEqual(one[0]?.id, blocked.id)

          const unknown = yield* Effect.flip(kernel.invoke(backlogReady, { id: 'zzzz' }))
          assert.strictEqual(unknown._tag, 'ItemNotFound')
        }),
      )
    }),
  )

  live('start refuses a blocked item, naming the blockers and the opt-out', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const blocker = yield* kernel.invoke(backlogCreate, { title: 'Blocker', status: 'todo' })
          const blocked = yield* kernel.invoke(backlogCreate, { title: 'Blocked', status: 'todo' })
          yield* kernel.invoke(backlogUpdate, { id: blocked.id, addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }] })

          const refused = yield* Effect.flip(kernel.invoke(backlogStart, { id: blocked.id }).pipe(as(alice)))
          assert.strictEqual(refused._tag, 'TransitionRefused', 'a blocked start does not create a thread')
          if (refused._tag === 'TransitionRefused') {
            assert.include(refused.hint, `b:${blocker.id}`)
            assert.include(refused.hint, 'ignoreReadiness')
          }
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: blocked.id })).item.status, 'todo', 'the refusal started nothing')
        }),
      )
    }),
  )

  live('split creates ordered children and rolls the parent to review once they are done', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parent = yield* kernel.invoke(backlogCreate, { title: 'Parent', status: 'todo', priority: 'high', tags: ['web'] })
          const split = yield* kernel.invoke(backlogSplit, { id: parent.id, children: [{ title: 'one' }, { title: 'two' }], sequential: true })
          assert.lengthOf(split.children, 2)
          for (const child of split.children) {
            assert.strictEqual(child.parent, parent.id)
            assert.strictEqual(child.status, 'todo')
            assert.deepStrictEqual(child.tags, ['web'], "a child defaults to the parent's tags")
            assert.strictEqual(child.priority, 'high', 'and to its priority')
          }
          const [first, second] = split.children
          assert.deepStrictEqual(
            second?.links.map(link => [link.target, link.relation]),
            [[first?.id, 'depends-on']],
            'sequential makes each child wait on the one before it',
          )

          const readiness = (yield* kernel.invoke(backlogReady, { id: parent.id }))[0]
          assert.strictEqual(readiness?.ready, false)
          assert.deepStrictEqual(readiness?.reasons, [{ _tag: 'OpenChildren', items: split.children.map(child => child.id) }])

          const activity = (yield* kernel.invoke(backlogGet, { id: parent.id })).activity
          const splitEntry = activity.find(entry => entry.text.startsWith('split into'))
          assert.include(splitEntry?.text ?? '', `b:${first?.id}`)
          assert.include(splitEntry?.text ?? '', `b:${second?.id}`)

          yield* kernel.invoke(backlogMove, { id: first?.id ?? '', status: 'done' })
          yield* kernel.invoke(backlogMove, { id: second?.id ?? '', status: 'done' })
          const rolled = (yield* kernel.invoke(backlogGet, { id: parent.id })).item
          assert.strictEqual(rolled.status, 'review', 'a parent of finished children goes to review, not done')
          assert.strictEqual(rolled.attention, 'review')
          assert.include(rolled.attentionNote ?? '', `b:${first?.id}`)
          assert.include(rolled.attentionNote ?? '', `b:${second?.id}`)
        }),
      )
    }),
  )

  live('parentWhenChildrenDone done closes the parent; dropped children leave it alone; a done item cannot be split', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { parentWhenChildrenDone: 'done' } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parent = yield* kernel.invoke(backlogCreate, { title: 'Parent', status: 'todo' })
          const split = yield* kernel.invoke(backlogSplit, { id: parent.id, children: [{ title: 'one' }, { title: 'two' }] })
          for (const child of split.children) yield* kernel.invoke(backlogMove, { id: child.id, status: 'done' })
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: parent.id })).item.status, 'done')

          const droppedParent = yield* kernel.invoke(backlogCreate, { title: 'Dropped children', status: 'todo' })
          const droppedChildren = yield* kernel.invoke(backlogSplit, { id: droppedParent.id, children: [{ title: 'one' }, { title: 'two' }] })
          for (const child of droppedChildren.children) yield* kernel.invoke(backlogMove, { id: child.id, status: 'dropped' })
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: droppedParent.id })).item.status, 'todo', 'nothing was done, so nothing rolls up')
        }),
      )
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const done = yield* kernel.invoke(backlogCreate, { title: 'Finished', status: 'todo' })
          yield* kernel.invoke(backlogMove, { id: done.id, status: 'done' })
          const refused = yield* Effect.flip(kernel.invoke(backlogSplit, { id: done.id, children: [{ title: 'later' }] }))
          assert.strictEqual(refused._tag, 'TransitionRefused')
          if (refused._tag === 'TransitionRefused') assert.include(refused.hint, 'backlog.move')
        }),
      )
    }),
  )

  live('ready and split are agent tools', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const tools = (yield* kernel.invoke(toolsList, {})).tools.map(tool => tool.operation)
          assert.includeMembers(tools, ['backlog.ready', 'backlog.split'])
          assert.include(
            (yield* kernel.invoke(backlogList, {})).columns.map(column => column.id),
            'review',
          )
        }),
      )
    }),
  )

  live('the ready panel is a layout contribution', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const panels = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ _tag: Schema.String, id: Schema.String })))(
            yield* kernel.invokeEncoded('ui.contributions', {}),
          )
          assert.deepInclude(panels, { _tag: 'PanelKind', id: 'backlog.ready' }, 'the web panel is a layout contribution')
        }),
      )
    }),
  )
})
