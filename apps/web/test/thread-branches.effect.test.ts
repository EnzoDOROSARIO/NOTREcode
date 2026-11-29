// @vitest-environment happy-dom
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { Message, Thread, ThreadDiff, ThreadTree } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import {
  CompareBranches,
  ForkThread,
  HandOff,
  LoadBranches,
  ThreadBranchesEvents,
  ThreadBranchesMessage,
  ThreadBranchesNoDeps,
} from '../src/web/views/thread-branches-component.ts'
import { type ThreadHeaderFacts, threadHeaderChannels } from '../src/web/views/thread-header-facts.ts'

/**
 * The thread's branches as an Effect UI component (G5/G16): a header button opening a sheet with the lineage tree
 * (`threads.tree`), a compare view (`threads.diff`), "Branch from here" (`threads.fork`) and a handoff
 * (`threads.handoff`). It reads and writes through those operations itself; what it opens, the panel opens.
 */

const facts = (seed: Partial<ThreadHeaderFacts> = {}): ThreadHeaderFacts => ({ scope: '', threadId: 't1', runId: '', runActive: false, ...seed })

const me = { id: 'u1', kind: 'human' as const, installation: null }

const thread = (id: string, title: string): Thread => ({
  id,
  title,
  project: null,
  createdBy: me,
  createdAt: 0,
  updatedAt: 0,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const tree: ThreadTree = {
  rootId: 't1',
  focusId: 't1',
  truncated: false,
  nodes: [
    { thread: thread('t1', 'Why does login fail?'), parent: null, depth: 0, messages: 2, lastSeq: 2 },
    { thread: thread('t2', 'Why does login fail? (fork)'), parent: { threadId: 't1', kind: 'fork', seq: 2 }, depth: 1, messages: 4, lastSeq: 4 },
  ],
}

const message = (seq: number, text: string): Message => ({
  id: `m${seq}`,
  thread: 't2',
  seq,
  parts: [{ _tag: 'Text', text }],
  author: me,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const diff: ThreadDiff = {
  left: { thread: thread('t1', 'Why does login fail?'), messages: [], after: 0 },
  right: { thread: thread('t2', 'Why does login fail? (fork)'), messages: [message(3, 'Try the session store instead.')], after: 1 },
  relation: 'related',
  common: 2,
  commonSeq: 2,
}

const button = Locator.attr('id', 'open-branches')
const sheet = Locator.attr('id', 'branches-sheet')

/** The sheet on `panel`, opened and loaded with the tree and two agents. */
const loaded = (panel: string, seed: Partial<ThreadHeaderFacts> = {}) =>
  Effect.gen(function* () {
    threadHeaderChannels.of(panel).publish(facts(seed))
    const s = yield* HtmlScene.make(ThreadBranchesNoDeps, { panel })
    s.click(Locator.attr('id', seed.scope === undefined ? 'open-branches' : `open-branches--${seed.scope}`)).expectHas(LoadBranches.make({ threadId: 't1' }))
    s.resolve(LoadBranches, ThreadBranchesMessage.Loaded({ tree, agents: ['claude', 'codex'] }))
    return s
  })

describe('the branches button', () => {
  it.effect('shows once a thread exists, and opens the sheet it controls', () =>
    Effect.gen(function* () {
      threadHeaderChannels.of('b-new').publish(facts({ threadId: '' }))
      const empty = yield* HtmlScene.make(ThreadBranchesNoDeps, { panel: 'b-new' })
      empty.expect(button).toBeAbsent()

      threadHeaderChannels.of('b-open').publish(facts())
      const s = yield* HtmlScene.make(ThreadBranchesNoDeps, { panel: 'b-open' })
      s.expect(button).toHaveAttribute('aria-expanded', 'false')
      s.expect(button).toHaveAttribute('aria-haspopup', 'dialog')
      s.expect(button).toHaveAttribute('aria-controls', 'branches-sheet')
      s.expect(button).toHaveAttribute('title', 'Branches and handoff')
      s.expect(HtmlLocator.role('button', { name: 'Branches' })).toExist()
      s.click(button).expectHas(LoadBranches.make({ threadId: 't1' }))
      s.expect(button).toHaveAttribute('aria-expanded', 'true')
      s.expect(HtmlLocator.role('dialog', { name: 'Branches' })).toExist()
      s.resolve(LoadBranches, ThreadBranchesMessage.Loaded({ tree, agents: [] }))
    }),
  )
})

describe('the branches sheet', () => {
  it.effect('lists the lineage tree with each fork point, the open thread marked current', () =>
    Effect.gen(function* () {
      const s = yield* loaded('b-tree')
      s.expect(Locator.inside(Locator.attr('id', 'branch-tree'), Locator.tag('li'))).toHaveCount(2)
      s.expect(Locator.attr('data-thread', 't2')).toHaveText(/fork@2/u)
      s.expect(Locator.attr('data-thread', 't1')).toHaveAttribute('aria-current', 'true')
      s.expect(Locator.attr('data-thread', 't2')).toHaveAttribute('aria-current', 'false')
      s.expect(Locator.text('Branches · 2')).toExist()
      s.expect(Locator.attr('id', 'handoff-agent')).toHaveValue('claude')
    }),
  )

  it.effect('compares a branch with this thread, and Back returns to the tree', () =>
    Effect.gen(function* () {
      const s = yield* loaded('b-compare')
      s.click(HtmlLocator.role('button', { name: 'Compare' })).expectHas(CompareBranches.make({ threadId: 't1', otherId: 't2' }))
      s.resolve(CompareBranches, ThreadBranchesMessage.DiffLoaded({ diff }))
      s.expect(Locator.attr('id', 'branch-diff')).toHaveText(/related · shared through seq 2/u)
      s.expect(Locator.attr('id', 'branch-diff')).toHaveText(/Try the session store instead\./u)
      s.expect(Locator.attr('id', 'branch-tree')).toBeAbsent()
      s.click(Locator.attr('id', 'branch-diff-close'))
      s.expect(Locator.attr('id', 'branch-tree')).toExist()
    }),
  )

  it.effect('a row opens its thread; Branch from here opens the fork', () =>
    Effect.gen(function* () {
      const s = yield* loaded('b-fork')
      s.click(Locator.attr('title', 'Why does login fail? (fork)')).emitted(
        ThreadBranchesEvents.OpenThread({ threadId: 't2', title: 'Why does login fail? (fork)', runId: null }),
      )
      s.expect(sheet).toBeAbsent()
      s.click(button).expectHas(LoadBranches.make({ threadId: 't1' }))
      s.resolve(LoadBranches, ThreadBranchesMessage.Loaded({ tree, agents: ['claude'] }))
      s.click(Locator.attr('id', 'branch-fork')).expectHas(ForkThread.make({ threadId: 't1' }))
      s.expect(Locator.attr('id', 'branch-fork')).toBeDisabled()
      s.resolve(ForkThread, ThreadBranchesMessage.Opened({ threadId: 't3', title: 'Why does login fail? (fork)', runId: null }))
      s.emitted(ThreadBranchesEvents.OpenThread({ threadId: 't3', title: 'Why does login fail? (fork)', runId: null }))
      s.expect(sheet).toBeAbsent()
    }),
  )

  it.effect('hands off to the chosen agent and mode, and opens the handoff thread following its run', () =>
    Effect.gen(function* () {
      const s = yield* loaded('b-handoff')
      s.change(Locator.attr('id', 'handoff-agent'), 'codex')
      s.change(Locator.attr('id', 'handoff-mode'), 'continue')
      s.expect(Locator.attr('id', 'handoff-mode')).toHaveValue('continue')
      s.click(Locator.attr('id', 'handoff-submit')).expectHas(HandOff.make({ threadId: 't1', agent: 'codex', mode: 'continue', title: 'Why does login fail?' }))
      s.resolve(HandOff, ThreadBranchesMessage.Opened({ threadId: 't1', title: 'Why does login fail?', runId: 'r9' }))
      s.emitted(ThreadBranchesEvents.OpenThread({ threadId: 't1', title: 'Why does login fail?', runId: 'r9' }))
    }),
  )

  it.effect('a failed read says why, in the sheet', () =>
    Effect.gen(function* () {
      threadHeaderChannels.of('b-failed').publish(facts())
      const s = yield* HtmlScene.make(ThreadBranchesNoDeps, { panel: 'b-failed' })
      s.click(button).resolve(LoadBranches, ThreadBranchesMessage.Failed({ message: 'threads.tree failed: the kernel is gone.' }))
      s.expect(Locator.attr('id', 'branches-error')).toHaveText('threads.tree failed: the kernel is gone.')
      s.expect(Locator.attr('id', 'branches-error')).toHaveAttribute('role', 'alert')
    }),
  )

  it.effect('Escape and Close shut the sheet and give focus back to the button', () =>
    Effect.gen(function* () {
      const s = yield* loaded('b-escape')
      s.keydown(sheet, 'Escape').expectDefaultPrevented()
      s.expect(sheet).toBeAbsent()
      s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true })
      s.click(button).resolve(LoadBranches, ThreadBranchesMessage.Loaded({ tree, agents: [] }))
      s.expect(Locator.attr('id', 'handoff-submit')).toBeDisabled()
      s.click(Locator.attr('id', 'branches-close'))
      s.expect(sheet).toBeAbsent()
      s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true })
      s.click(button).resolve(LoadBranches, ThreadBranchesMessage.Loaded({ tree, agents: [] }))
      s.keydown(sheet, 'a').expectIgnored()
    }),
  )

  it.effect('another thread in the tab closes the sheet', () =>
    Effect.gen(function* () {
      const s = yield* loaded('b-switch')
      s.subscription('facts', ThreadBranchesMessage.Received({ facts: facts({ threadId: 't2' }) }))
      s.expect(sheet).toBeAbsent()
      s.expect(button).toHaveAttribute('aria-expanded', 'false')
    }),
  )

  it.effect('another tab draws its own ids', () =>
    Effect.gen(function* () {
      const s = yield* loaded('b-other', { scope: 'b-other' })
      s.expect(Locator.attr('id', 'open-branches--b-other')).toHaveAttribute('aria-controls', 'branches-sheet--b-other')
      s.expect(Locator.attr('id', 'branches-sheet--b-other')).toExist()
      s.expect(Locator.attr('id', 'branch-tree--b-other')).toExist()
      s.expect(button).toBeAbsent()
    }),
  )
})
