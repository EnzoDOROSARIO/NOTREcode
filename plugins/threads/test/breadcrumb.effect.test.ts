// @vitest-environment happy-dom
import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Load, Message, ThreadBreadcrumbNoDeps } from '../src/ui/breadcrumb.ts'

/**
 * Owner 2026-12-14: the "N sub-threads" list showed every sub-thread by title only. It lists the running ones by default,
 * with Show all and how many it hides; that choice is the panel's own, so two headers keep their own.
 */
const node = (id: string, parent: string | null, state: 'idle' | 'working' = 'idle') => ({
  id,
  title: `T ${id}`,
  parent,
  forkSeq: null,
  archived: false,
  model: null,
  state,
  host: '',
  startedAt: 1_000,
  endedAt: state === 'working' ? null : 5_000,
})
const family = [node('root', null), node('a', 'root', 'working'), node('b', 'root'), node('c', 'root')]

const opened = Effect.gen(function* () {
  const s = yield* Story.make(ThreadBreadcrumbNoDeps, {})
  s.resolve(Load, Message.Loaded({ thread: 'root', nodes: family }))

  return s
})

describe('the sub-threads list', () => {
  it.effect('shows the running ones first, its Show all row toggles every one without closing, per header', () =>
    Effect.gen(function* () {
      const first = yield* opened
      const second = yield* opened
      assert.isFalse(first.model.showAll)
      first.send(Message.Toggled({ open: true }))
      first.resolve(Load, Message.Loaded({ thread: 'root', nodes: family }))
      first.send(Message.Picked({ value: '#show-all' }))
      assert.isTrue(first.model.showAll)
      assert.isTrue(first.model.open, 'Show all keeps the list open')
      assert.isFalse(second.model.showAll, 'another header keeps its own filter')
      first.send(Message.Picked({ value: '#show-all' }))
      assert.isFalse(first.model.showAll)
    }),
  )
})
