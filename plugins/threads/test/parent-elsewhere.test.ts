import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { threadsLink, threadsList } from '../src/contracts.ts'
import { threadsCounts, threadsFacts, threadsPlacementFacts } from '../src/facts-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, createThread, database, send } from './harness.ts'

/**
 * A thread started from another project (or from a coordinator with none) says so in its facts by a Boolean, never by
 * the parent's project path, and a project's thread list and counts place it as a row of its own.
 */
describe('a thread whose parent is in another project', () => {
  it.effect('facts carry parentElsewhere; a project’s counts equal the top rows of its list, and all-project counts stay as before', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const coordinator = yield* createThread(kernel, { title: 'coordinator' })
      const lead = yield* createThread(kernel, { title: 'lead', project: '/p/a' })
      const executor = yield* createThread(kernel, { title: 'executor', project: '/p/a' })
      const ordinary = yield* createThread(kernel, { title: 'ordinary', project: '/p/a' })
      const noProjectChild = yield* createThread(kernel, { title: 'no project child' })
      const other = yield* createThread(kernel, { title: 'other project', project: '/p/b' })
      const link = (thread: typeof lead, parentId: string) => kernel.invoke(threadsLink, { threadId: thread.id, parentId, kind: 'subagent' })
      yield* link(lead, coordinator.id)
      yield* link(executor, lead.id)
      yield* link(noProjectChild, lead.id)
      yield* Effect.forEach([coordinator, lead, executor, ordinary, noProjectChild, other], thread => send(kernel, thread.id, 'hello'))

      const factsOf = (ids: ReadonlyArray<string>) =>
        kernel.invoke(threadsFacts, { threads: ids }).pipe(
          withInvocation(alice),
          Effect.map(read => new Map(read.facts.map(fact => [fact.thread, fact]))),
        )
      const facts = yield* factsOf([coordinator.id, lead.id, executor.id, ordinary.id, noProjectChild.id, other.id])
      assert.isTrue(facts.get(lead.id)?.parentElsewhere, 'a parent in no project is elsewhere for a thread in a project')
      assert.isTrue(facts.get(noProjectChild.id)?.parentElsewhere, 'a parent in a project is elsewhere for a thread in none')
      assert.isUndefined(facts.get(executor.id)?.parentElsewhere, 'a child of the same project is not elsewhere')
      assert.isUndefined(facts.get(ordinary.id)?.parentElsewhere)
      assert.isUndefined(facts.get(coordinator.id)?.parentElsewhere)
      assert.strictEqual(facts.get(lead.id)?.parent, coordinator.id)

      const placement = yield* kernel.invoke(threadsPlacementFacts, { project: '/p/a' }).pipe(withInvocation(alice))
      const placed = new Map(placement.facts.map(fact => [fact.thread, fact]))
      assert.isTrue(placed.get(lead.id)?.parentElsewhere)
      assert.isUndefined(placed.get(executor.id)?.parentElsewhere)

      const list = (input: { readonly project?: string; readonly roots: boolean; readonly rootsPerProject?: boolean }) =>
        kernel.invoke(threadsList, { ...input, limit: 200 }).pipe(
          withInvocation(alice),
          Effect.map(page => page.threads.map(thread => thread.id).sort()),
        )
      const counts = (input: { readonly project?: string }) => kernel.invoke(threadsCounts, input).pipe(withInvocation(alice))

      const projectRows = yield* list({ project: '/p/a', roots: true, rootsPerProject: true })
      const projectCounts = yield* counts({ project: '/p/a' })
      assert.deepStrictEqual(projectRows, [lead.id, ordinary.id].sort(), 'the lead and the ordinary thread are top rows')
      assert.strictEqual(
        projectCounts.sections['needs-you'] +
          projectCounts.sections.pinned +
          projectCounts.sections.active +
          projectCounts.sections.failed +
          projectCounts.sections.idle +
          projectCounts.sections.done,
        projectRows.length,
        'the section counts add up to the top rows drawn',
      )
      assert.strictEqual(projectCounts.all, 3, 'all counts every thread of the project, nested ones included')

      const allRows = yield* list({ roots: true })
      const allCounts = yield* counts({})
      assert.deepStrictEqual(allRows, [coordinator.id, ordinary.id, other.id].sort(), 'without rootsPerProject the lead stays under its coordinator')
      assert.strictEqual(
        allCounts.sections['needs-you'] +
          allCounts.sections.pinned +
          allCounts.sections.active +
          allCounts.sections.failed +
          allCounts.sections.idle +
          allCounts.sections.done,
        allRows.length,
        'all-project counts are unchanged',
      )
    }).pipe(Effect.provide(database)),
  )
})
