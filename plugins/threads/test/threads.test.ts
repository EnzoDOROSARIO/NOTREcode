import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { leftoversPlugin } from '@notrecode/leftovers'
import { leftoversOwnerGone } from '@notrecode/leftovers/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { TestClock } from 'effect/testing'
import {
  messagesList,
  threadsArchive,
  threadsCreate,
  threadsExport,
  threadsFork,
  threadsGet,
  threadsImport,
  threadsLink,
  threadsList,
  threadsRename,
  threadsTree,
  threadsUnarchive,
} from '../src/contracts.ts'
import { makeThreadsPlugin, threadsPlugin } from '../src/index.ts'
import { makePortableThreadsPlugin } from '../src/portable.ts'
import { alice, createThread, database, send, watchThreads } from './harness.ts'

describe('threads', () => {
  it.effect('create, get, list and rename; the creator is the calling participant', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const login = yield* createThread(kernel, { title: 'Fix login', project: 'web' })
      yield* createThread(kernel, { title: 'Write docs', project: 'docs' })
      // The list sorts by updated time: move the clock so the rename is strictly newer than both creates.
      yield* TestClock.adjust('10 millis')
      assert.deepStrictEqual(login.createdBy, { id: 'alice', kind: 'human', installation: null })
      assert.strictEqual((yield* kernel.invoke(threadsGet, { thread: login.id })).title, 'Fix login')
      assert.deepStrictEqual(
        (yield* kernel.invoke(threadsList, { project: 'web' })).threads.map(thread => thread.title),
        ['Fix login'],
      )
      const renamed = yield* kernel.invoke(threadsRename, { thread: login.id, title: 'Fix OAuth login' })
      assert.strictEqual(renamed.title, 'Fix OAuth login')
      assert.strictEqual((yield* kernel.invoke(threadsGet, { thread: login.id })).title, 'Fix OAuth login')
      assert.deepStrictEqual(
        (yield* kernel.invoke(threadsList, {})).threads.map(thread => thread.title),
        ['Fix OAuth login', 'Write docs'],
        'most recently updated first',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('a page names the threads nothing was ever sent in, so a list groups its drafts on the first draw', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const draft = yield* createThread(kernel, { title: 'Just a title' })
      const written = yield* createThread(kernel, { title: 'Written in' })
      yield* send(kernel, written.id, 'hi')
      const page = yield* kernel.invoke(threadsList, {})
      assert.deepStrictEqual(page.empty, [draft.id], 'only the thread no message was sent in is a draft')
      assert.deepStrictEqual(page.threads.map(thread => thread.id).toSorted(), [draft.id, written.id].toSorted(), 'both threads stay on the page')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a thread that names no project records the server’s own, unless it is a plain chat or its parent has none', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makeThreadsPlugin({ serverProject: 'server-project' })])
      const root = yield* kernel.invoke(threadsCreate, { title: 'Root' })
      assert.strictEqual(root.project, 'server-project')
      assert.strictEqual((yield* kernel.invoke(threadsCreate, { title: 'Named', project: 'other' })).project, 'other')
      const chat = yield* kernel.invoke(threadsCreate, { title: 'Chat', folder: 'none' })
      assert.isNull(chat.project)
      assert.isNull((yield* kernel.invoke(threadsCreate, { title: 'Child of a chat', parent: chat.id })).project)
      const from = (thread: string) => withInvocation({ participant: { id: 'agent:claude-code', kind: 'agent' }, scope: { thread }, correlationId: 'call-1' })
      assert.isNull((yield* kernel.invoke(threadsCreate, { title: 'From a chat' }).pipe(from(chat.id))).project)
      assert.isNull((yield* kernel.invoke(threadsCreate, { title: 'From an unknown thread' }).pipe(from('unknown'))).project)
    }).pipe(Effect.provide(database)),
  )

  it.effect('a thread an agent or MCP caller creates from another thread is linked under that thread', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const parent = yield* createThread(kernel, { title: 'Parent', project: 'parent-project' })
      const from = (participant: Participant) => withInvocation({ participant, scope: { thread: parent.id }, correlationId: 'call-1' })
      const parentOf = (threadId: string) =>
        Effect.map(kernel.invoke(threadsTree, { threadId }), tree => tree.nodes.find(node => node.thread.id === threadId)?.parent ?? null)
      const byMcp = yield* kernel.invoke(threadsCreate, { title: 'Asked by an MCP client' }).pipe(from({ id: 'mcp:claude-code', kind: 'mcp' }))
      assert.deepStrictEqual(yield* parentOf(byMcp.id), { threadId: parent.id, kind: 'subagent', seq: null })
      const byAgent = yield* kernel.invoke(threadsCreate, { title: 'Asked by an agent' }).pipe(from({ id: 'agent:claude-code', kind: 'agent' }))
      assert.strictEqual((yield* parentOf(byAgent.id))?.threadId, parent.id)
      assert.strictEqual(byMcp.project, parent.project)
      assert.strictEqual(byAgent.project, parent.project)
      const chat = yield* kernel.invoke(threadsCreate, { title: 'Chat', parent: parent.id, folder: 'none' })
      assert.isNull(chat.project)
      assert.strictEqual(chat.folder, 'none')
      const explicit = yield* kernel.invoke(threadsCreate, { title: 'Elsewhere', parent: parent.id, project: 'other' })
      assert.strictEqual(explicit.project, 'other')
      // A person starting a thread while another thread is open does not nest it under that thread.
      const byHuman = yield* kernel.invoke(threadsCreate, { title: 'Started by a person' }).pipe(from({ id: 'alice', kind: 'human' }))
      assert.isNull(byHuman.project)
      assert.isNull(yield* parentOf(byHuman.id))
    }).pipe(Effect.provide(database)),
  )

  // Owner 2026-12-15: an outside lead's retries ("Fix (r3)…") were created as a person with no link, so the list drew them
  // as roots. `parent` nests them; a missing or unreadable parent refuses the create and leaves no thread behind.
  it.effect('a named parent nests the new thread; a missing or unreadable parent refuses it and creates nothing', () =>
    Effect.gen(function* () {
      const hidden = { value: '' }
      const denyHidden = definePlugin({
        id: 'fixture-deny-hidden',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(threadsGet).admit({
            name: 'hidden-thread',
            guard: input => Effect.succeed(input.thread === hidden.value ? Verdict.deny('not shared with you') : Verdict.allow),
          }),
        ]),
      })
      const kernel = yield* makeKernelWithBus([threadsPlugin, denyHidden])
      const lead = yield* createThread(kernel, { title: 'Lead' })
      const other = yield* createThread(kernel, { title: 'Other' })
      const secret = yield* createThread(kernel, { title: 'Secret' })
      hidden.value = secret.id
      const parentOf = (threadId: string) =>
        Effect.map(kernel.invoke(threadsTree, { threadId }), tree => tree.nodes.find(node => node.thread.id === threadId)?.parent ?? null)
      const create = (input: typeof threadsCreate.input.Type, as: Participant = { id: 'alice', kind: 'human' }) =>
        kernel.invoke(threadsCreate, input).pipe(withInvocation({ participant: as, scope: { thread: other.id }, correlationId: 'call-1' }))

      const retry = yield* create({ title: 'Fix (r3)', parent: lead.id })
      assert.deepStrictEqual(yield* parentOf(retry.id), { threadId: lead.id, kind: 'subagent', seq: null }, 'a person naming a parent nests it')
      const byPrefix = yield* create({ title: 'Fix (r4)', parent: lead.id.slice(0, 8) })
      assert.strictEqual((yield* parentOf(byPrefix.id))?.threadId, lead.id, 'a unique prefix names the parent')
      // An agent names its own thread or one below it, never another: a new thread asks what its parent asks.
      const agent: Participant = { id: 'agent:claude-code', kind: 'agent' }
      const mine = yield* create({ title: 'Delegated', parent: other.id }, agent)
      assert.strictEqual((yield* parentOf(mine.id))?.threadId, other.id, 'an agent names its own thread')
      const below = yield* create({ title: 'Delegated further', parent: mine.id }, agent)
      assert.strictEqual((yield* parentOf(below.id))?.threadId, mine.id, 'and one started from it, at any depth')
      const deeper = yield* create({ title: 'Delegated further still', parent: below.id.slice(0, 8) }, { id: 'mcp:claude-code', kind: 'mcp' })
      assert.strictEqual((yield* parentOf(deeper.id))?.threadId, below.id)
      const held = (yield* kernel.invoke(threadsList, {})).threads.length
      for (const participant of [agent, { id: 'mcp:claude-code', kind: 'mcp' } as const]) {
        const refused = yield* Effect.flip(create({ title: 'Elsewhere', parent: lead.id }, participant))
        assert.strictEqual(refused._tag, 'ThreadParentRefused', `${participant.kind}: another thread is not its to name`)
      }
      const link = (threadId: string, parentId: string) =>
        kernel
          .invoke(threadsLink, { threadId, parentId, kind: 'delegation' })
          .pipe(withInvocation({ participant: agent, scope: { thread: other.id }, correlationId: 'call-3' }))
      const moved = yield* Effect.flip(link(other.id, lead.id))
      assert.strictEqual(moved._tag, 'ThreadParentRefused', 'nor does it hang its own thread under another one')
      assert.strictEqual((yield* Effect.flip(link(mine.id, lead.id)))._tag, 'ThreadParentRefused', 'nor one it started')
      assert.strictEqual((yield* parentOf(mine.id))?.threadId, other.id, 'the recorded parent stays')
      yield* link(deeper.id, mine.id)
      const outside = yield* Effect.flip(
        kernel
          .invoke(threadsCreate, { title: 'From no thread', parent: lead.id })
          .pipe(withInvocation({ participant: { id: 'mcp:outside', kind: 'mcp' }, scope: {}, correlationId: 'call-2' })),
      )
      assert.strictEqual(outside._tag, 'ThreadParentRefused', 'a program with no thread of its own has none to name')
      assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, held, 'a refused parent creates no thread')
      const root = yield* create({ title: 'Plain' })
      assert.isNull(yield* parentOf(root.id), 'no parent named: a person’s thread stays a root')

      const before = (yield* kernel.invoke(threadsList, {})).threads.length
      const missing = yield* Effect.flip(create({ title: 'Orphan', parent: 'f'.repeat(36) }))
      assert.strictEqual(missing._tag, 'ThreadNotFound')
      const unreadable = yield* Effect.flip(create({ title: 'Peeking', parent: secret.id }))
      assert.strictEqual(unreadable._tag, 'ThreadNotFound', 'an unreadable parent reads as missing, never as denied')
      assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, before, 'a refused parent creates no thread')
    }).pipe(Effect.provide(database)),
  )

  it.effect('an agent forks its own thread or one below it; any other is refused and leaves no thread behind', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const lead = yield* createThread(kernel, { title: 'Lead' })
      const own = yield* createThread(kernel, { title: 'Own' })
      yield* send(kernel, lead.id, 'the lead’s plan')
      for (const participant of [{ id: 'agent:claude-code', kind: 'agent' } as const, { id: 'mcp:claude-code', kind: 'mcp' } as const]) {
        const from = withInvocation({ participant, scope: { thread: own.id }, correlationId: 'fork-1' })
        const below = yield* kernel.invoke(threadsCreate, { title: 'Below' }).pipe(from)
        assert.strictEqual((yield* kernel.invoke(threadsFork, { threadId: own.id }).pipe(from)).forkedFrom?.threadId, own.id)
        assert.strictEqual((yield* kernel.invoke(threadsFork, { threadId: below.id }).pipe(from)).forkedFrom?.threadId, below.id)
        const held = (yield* kernel.invoke(threadsList, {})).threads.length
        const refused = yield* Effect.flip(kernel.invoke(threadsFork, { threadId: lead.id }).pipe(from))
        assert.strictEqual(refused._tag, 'ThreadParentRefused', `${participant.kind}: a fork hangs under its source, so the same rule holds`)
        assert.include('hint' in refused ? refused.hint : '', 'send that thread a message')
        assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, held)
      }
      assert.strictEqual((yield* kernel.invoke(threadsFork, { threadId: lead.id })).forkedFrom?.threadId, lead.id, 'a person forks any thread')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a thread an agent imports hangs under its own thread, whatever the document names', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const lead = yield* createThread(kernel, { title: 'Lead' })
      const own = yield* createThread(kernel, { title: 'Own' })
      const document = yield* kernel.invoke(threadsExport, { threadId: lead.id })
      const elsewhere = { ...document, thread: { ...document.thread, id: 'from-another-installation' } }
      const parentOf = (threadId: string) =>
        Effect.map(kernel.invoke(threadsTree, { threadId }), tree => tree.nodes.find(node => node.thread.id === threadId)?.parent?.threadId ?? null)
      for (const participant of [{ id: 'agent:claude-code', kind: 'agent' } as const, { id: 'mcp:claude-code', kind: 'mcp' } as const]) {
        const from = withInvocation({ participant, scope: { thread: own.id }, correlationId: 'import-1' })
        const copy = yield* kernel.invoke(threadsImport, { document, asNew: true }).pipe(from)
        assert.strictEqual(yield* parentOf(copy.id), own.id, `${participant.kind}: the copy of a thread stored here`)
        assert.strictEqual(copy.importedFrom?.threadId, lead.id, 'the source stays visible')
        const foreign = yield* kernel.invoke(threadsImport, { document: elsewhere, asNew: true }).pipe(from)
        assert.strictEqual(yield* parentOf(foreign.id), own.id, `${participant.kind}: and one from another installation`)
      }
      // A program with no thread of its own has nothing to hang it under: it cannot pick a thread stored here either.
      const outside = withInvocation({ participant: { id: 'mcp:outside', kind: 'mcp' }, scope: {}, correlationId: 'import-2' })
      const held = (yield* kernel.invoke(threadsList, {})).threads.length
      assert.strictEqual((yield* Effect.flip(kernel.invoke(threadsImport, { document, asNew: true }).pipe(outside)))._tag, 'ThreadParentRefused')
      assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, held, 'a refused import leaves no thread behind')
      assert.isNull(yield* parentOf((yield* kernel.invoke(threadsImport, { document: elsewhere, asNew: true }).pipe(outside)).id))
      const byPerson = yield* kernel.invoke(threadsImport, { document, asNew: true })
      assert.strictEqual(yield* parentOf(byPerson.id), lead.id, 'a person’s copy keeps its place under the source')
    }).pipe(Effect.provide(database)),
  )

  it.live('an absolute project is checked through its symlinks, and the thread keeps the path the caller named', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      // An editor hands over its own cwd, which `/tmp` (a symlink to `/private/tmp` on macOS) and `/var` start: the check
      // stats the real form, so the named path still exists while a raw comparison would refuse it.
      const real = yield* fs.makeTempDirectoryScoped()
      const link = path.join(yield* fs.makeTempDirectoryScoped(), 'editor-cwd')
      yield* fs.symlink(real, link)
      const thread = yield* createThread(kernel, { title: 'From the editor', project: link })
      assert.strictEqual(thread.project, link)
      const refused = yield* Effect.flip(createThread(kernel, { title: 'Nowhere', project: path.join(link, 'missing') }))
      assert.strictEqual(refused._tag, 'ThreadProjectUnavailable')
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('portable threads treat absolute projects as labels even when file services are available', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const project = path.join(yield* fs.makeTempDirectoryScoped(), 'not-a-host-checkout')
      const kernel = yield* makeKernelWithBus([makePortableThreadsPlugin()])
      const thread = yield* createThread(kernel, { title: 'Hosted project', project })
      assert.strictEqual(thread.project, project)
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('answers the leftovers ownership seam: an archived or purged thread is gone, an open one is still live', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      // A home of its own: this test never records a ledger row, but the plugin resolves its home when it loads.
      const home = path.join(yield* fs.makeTempDirectoryScoped(), 'home')
      const kernel = yield* makeKernelWithBus([leftoversPlugin({ kinds: ['owned'], home }), makePortableThreadsPlugin()])
      const live = yield* createThread(kernel, { title: 'Still open' })
      const archived = yield* createThread(kernel, { title: 'Archived' })
      yield* kernel.invoke(threadsArchive, { thread: archived.id })
      const owner = (thread: string) => ({ thread, by: { id: 'alice', kind: 'human' as const }, test: false, pid: null, since: 1_000 })
      assert.strictEqual((yield* kernel.invoke(leftoversOwnerGone, owner(live.id))).state, 'live')
      const gone = yield* kernel.invoke(leftoversOwnerGone, owner(archived.id))
      assert.isTrue(gone.state === 'gone' && gone.reason.includes('archived'), 'the reason names the archive that ended the owner')
      const purged = yield* kernel.invoke(leftoversOwnerGone, owner('a-thread-that-was-purged'))
      assert.isTrue(purged.state === 'gone' && purged.reason.includes('no longer exists'), 'a purged thread is gone too, and says so')
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('invalid titles and unknown threads fail with typed errors that say how to recover', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded('threads.create', { title: '' })))._tag, 'InvalidInput')
      assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded('threads.create', { title: ' padded ' })))._tag, 'InvalidInput')
      const missing = yield* Effect.flip(kernel.invoke(threadsGet, { thread: 'nope' }))
      assert.isTrue(
        missing._tag === 'ThreadNotFound' && missing.hint.includes('notre threads list --all'),
        'the hint names the command that lists every thread',
      )
      const encoded = yield* Effect.flip(kernel.invokeEncoded('messages.send', { thread: 'nope', parts: [{ _tag: 'Text', text: 'hi' }] }))
      assert.deepInclude(encoded, { _tag: 'OperationFailed', operationId: 'messages.send' })
    }).pipe(Effect.provide(database)),
  )

  it.live('archive is reversible: hidden and read-only while archived, nothing lost after unarchive', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'before')
      const archived = yield* kernel.invoke(threadsArchive, { thread: thread.id }).pipe(withInvocation(alice))
      assert.isNotNull(archived.archivedAt)
      const again = yield* kernel.invoke(threadsArchive, { thread: thread.id })
      assert.strictEqual(again.archivedAt, archived.archivedAt, 'archiving twice keeps the first timestamp')
      assert.deepStrictEqual((yield* kernel.invoke(threadsList, {})).threads, [])
      assert.deepStrictEqual(
        (yield* kernel.invoke(threadsList, { includeArchived: true })).threads.map(listed => listed.id),
        [thread.id],
      )
      assert.strictEqual((yield* Effect.flip(send(kernel, thread.id, 'while archived')))._tag, 'ThreadArchived')
      assert.strictEqual((yield* Effect.flip(kernel.invoke(threadsRename, { thread: thread.id, title: 'x' })))._tag, 'ThreadArchived')

      const restored = yield* kernel.invoke(threadsUnarchive, { thread: thread.id })
      assert.isNull(restored.archivedAt)
      assert.deepStrictEqual(
        (yield* kernel.invoke(threadsList, {})).threads.map(listed => listed.id),
        [thread.id],
      )
      yield* send(kernel, thread.id, 'after')
      const page = yield* kernel.invoke(messagesList, { thread: thread.id })
      assert.deepStrictEqual(
        page.messages.map(message => message.seq),
        [1, 2],
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('threads.watch: a snapshot, then upserts and removals in order', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const first = yield* createThread(kernel, { title: 'First', project: 'web' })
      const watch = yield* watchThreads(kernel, { project: 'web' })
      assert.deepInclude(watch.first, { _tag: 'Snapshot', threads: [first] })

      yield* createThread(kernel, { title: 'Elsewhere', project: 'docs' })
      const second = yield* createThread(kernel, { title: 'Second', project: 'web' })
      assert.deepInclude(yield* watch.next, { _tag: 'Upserted', thread: second }, 'other projects are filtered out')
      const renamed = yield* kernel.invoke(threadsRename, { thread: first.id, title: 'First, renamed' })
      assert.deepInclude(yield* watch.next, { _tag: 'Upserted', thread: renamed })
      yield* kernel.invoke(threadsArchive, { thread: first.id })
      assert.deepInclude(yield* watch.next, { _tag: 'Removed', thread: first.id })
      const restored = yield* kernel.invoke(threadsUnarchive, { thread: first.id })
      assert.deepInclude(yield* watch.next, { _tag: 'Upserted', thread: restored })
    }).pipe(Effect.provide(database)),
  )

  it.live('data and seq survive a new kernel on the same database; migrations run once', () =>
    Effect.gen(function* () {
      const thread = yield* Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* makeKernelWithBus([threadsPlugin])
          const created = yield* createThread(kernel)
          yield* send(kernel, created.id, 'one')

          return created
        }),
      )
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      assert.strictEqual((yield* kernel.generation).diagnostics.length, 0)
      assert.strictEqual((yield* send(kernel, thread.id, 'two')).seq, 2)
    }).pipe(Effect.provide(database)),
  )
})

describe('a thread id read accepts the prefix a list prints', () => {
  it.live('threads.get finds the thread from the first 8 characters of its id', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel, { title: 'Prefix me' })
      const found = yield* kernel.invoke(threadsGet, { thread: thread.id.slice(0, 8) })
      assert.strictEqual(found.id, thread.id)
      assert.strictEqual(found.title, 'Prefix me')
    }).pipe(Effect.provide(database)),
  )

  it.live('threads.get on an unknown prefix names the id it was given and the command that lists every one', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const missing = yield* Effect.flip(kernel.invoke(threadsGet, { thread: 'deadbeef' }))
      assert.include(missing._tag === 'ThreadNotFound' ? missing.hint : '', 'notre threads list --all')
    }).pipe(Effect.provide(database)),
  )

  it.live('a prefix shorter than the minimum says how many characters to pass', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      yield* createThread(kernel, { title: 'Prefix me' })
      const tooShort = yield* Effect.flip(kernel.invoke(threadsGet, { thread: 'abc' }))
      const hint = tooShort._tag === 'ThreadNotFound' ? tooShort.hint : ''
      assert.match(hint, /at least 8 characters of the thread id/u)
    }).pipe(Effect.provide(database)),
  )
})
