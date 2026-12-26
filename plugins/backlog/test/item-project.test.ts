import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { threadsGet } from '@notrecode/threads/contracts'
import { projectsAdd } from '@notrecode/threads/projects'
import { Effect, type Path, type Scope } from 'effect'
import { backlogCapture, backlogCreate, backlogGet, backlogList, backlogStart, backlogUpdate } from '../src/contracts.ts'
import { scratch, scriptedRoute, session } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices | Path.Path>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

/**
 * An item's project (`plugins/backlog/README.md`, the owner's ask `ask00098`): the composer that captures an item gives it
 * one, `backlog.create`, `backlog.capture` and `backlog.update` take the same field, `backlog.start` runs the item there
 * unless the caller names another folder, and a folder this installation does not know is refused with the command that
 * adds it. The projects are real folders on this machine, through the threads plugin's own `projects.add`.
 */
describe("a backlog item's project", () => {
  live('an item keeps the project it was given, every captured item gets it, and an update clears it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(projectsAdd, { path: dirs.root })

          const made = yield* kernel.invoke(backlogCreate, { title: 'Scoped', status: 'todo', project: dirs.root })
          assert.strictEqual(made.project, dirs.root, 'the item keeps the project it was created with')
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: made.id })).item.project, dirs.root, 'and the store keeps it')

          const captured = yield* kernel.invoke(backlogCapture, { text: '- one\n- two', project: dirs.root })
          assert.deepStrictEqual(
            captured.map(item => item.project),
            [dirs.root, dirs.root],
            'every item a capture makes belongs to the project the composer showed',
          )

          const plain = yield* kernel.invoke(backlogCreate, { title: 'Unscoped', status: 'todo' })
          assert.isNull(plain.project, 'an item nothing scoped belongs to no project')

          const cleared = yield* kernel.invoke(backlogUpdate, { id: made.id, project: null })
          assert.isNull(cleared.project, 'an update clears the project')
          const reset = yield* kernel.invoke(backlogUpdate, { id: made.id, project: dirs.root })
          assert.strictEqual(reset.project, dirs.root, 'and sets it again')
        }),
      )
    }),
  )

  live('a folder this installation does not know is refused, naming the command that adds it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const unknown = `${dirs.root}/nowhere`
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          // `dirs.root` is a real folder, but no project: only `projects.add` makes one known.
          const refused = yield* Effect.flip(kernel.invoke(backlogCreate, { title: 'Nowhere', project: dirs.root }))
          assert.strictEqual(refused._tag, 'ItemInvalid')
          if (refused._tag === 'ItemInvalid') {
            assert.include(refused.message, dirs.root)
            assert.include(refused.hint, `notre projects add ${dirs.root}`, 'the refusal says the one step that makes it a project')
          }
          const captured = yield* Effect.flip(kernel.invoke(backlogCapture, { text: 'nowhere', project: unknown }))
          assert.strictEqual(captured._tag, 'ItemInvalid', 'a capture refuses it too')
          const board = yield* kernel.invoke(backlogList, {})
          assert.isFalse(
            board.items.some(item => item.title === 'nowhere'),
            'and wrote no item for it',
          )

          yield* kernel.invoke(projectsAdd, { path: dirs.root })
          const known = yield* kernel.invoke(backlogCreate, { title: 'Known now', project: dirs.root })
          assert.strictEqual(known.project, dirs.root, 'the same folder is taken once a project names it')
          const refusedUpdate = yield* Effect.flip(kernel.invoke(backlogUpdate, { id: known.id, project: unknown }))
          assert.strictEqual(refusedUpdate._tag, 'ItemInvalid', 'an update refuses a folder nothing knows')
        }),
      )
    }),
  )

  live('a start runs the item in its own project; a project the caller names wins; none behaves as before', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(projectsAdd, { path: dirs.root })
          yield* kernel.invoke(projectsAdd, { path: dirs.workspace })

          const own = yield* kernel.invoke(backlogCreate, { title: 'In its project', status: 'todo', project: dirs.root })
          const started = yield* kernel.invoke(backlogStart, { id: own.id, route: scriptedRoute })
          assert.strictEqual(
            (yield* kernel.invoke(threadsGet, { thread: started.threadId })).project,
            dirs.root,
            "the attempt's thread runs in the item's project",
          )

          const scoped = yield* kernel.invoke(backlogCreate, { title: 'Named elsewhere', status: 'todo', project: dirs.root })
          const elsewhere = yield* kernel.invoke(backlogStart, { id: scoped.id, project: dirs.workspace, route: scriptedRoute })
          assert.strictEqual(
            (yield* kernel.invoke(threadsGet, { thread: elsewhere.threadId })).project,
            dirs.workspace,
            'the project the caller names wins over the item’s',
          )

          // Nothing on the item and nothing named: the caller's project scope, exactly what a start gave before.
          const plain = yield* kernel.invoke(backlogCreate, { title: 'In no project', status: 'todo' })
          const asBefore = yield* kernel.invoke(backlogStart, { id: plain.id, route: scriptedRoute })
          assert.strictEqual(
            (yield* kernel.invoke(threadsGet, { thread: asBefore.threadId })).project,
            dirs.workspace,
            'an item without a project starts in the caller’s project scope, as before',
          )
        }),
      )
    }),
  )
})
