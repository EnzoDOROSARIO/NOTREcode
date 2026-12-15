import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { agent } from '@notrecode/kernel-test/invocation'
import { Effect } from 'effect'
import {
  memoryApply,
  memoryArchive,
  memoryClean,
  memoryDigest,
  memoryDismiss,
  memoryList,
  memoryProposals,
  memoryPropose,
  memorySearch,
  memoryUnarchive,
} from '../src/contracts.ts'
import { memoryPlugin } from '../src/index.ts'
import { addNote, alice, database } from './harness.ts'

describe('memory.archive and memory.unarchive', () => {
  it.live('an archived note leaves retrieval, stays findable on request and comes back on unarchive', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const note = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Deploys go through the blue gateway.' })
      const [archived] = yield* kernel.invoke(memoryArchive, { ids: [note.id], reason: 'The gateway was retired.' })
      assert.isNumber(archived?.archivedAt)
      assert.strictEqual(archived?.archiveReason, 'The gateway was retired.')

      assert.deepStrictEqual(yield* kernel.invoke(memorySearch, { query: 'gateway' }), [], 'retrieval skips an archived note')
      assert.strictEqual((yield* kernel.invoke(memoryDigest, { project: 'notrecode' })).notes, 0, 'the digest skips it too')
      assert.deepStrictEqual(yield* kernel.invoke(memoryList, {}), [], 'the default list shows active notes')
      assert.deepStrictEqual(
        (yield* kernel.invoke(memoryList, { status: 'archived' })).map(listed => listed.id),
        [note.id],
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(memorySearch, { query: 'gateway', includeArchived: true })).map(hit => hit.note.id),
        [note.id],
        'an archived note is still searchable when asked',
      )

      const [restored] = yield* kernel.invoke(memoryUnarchive, { ids: [note.id] })
      assert.isUndefined(restored?.archivedAt)
      assert.deepStrictEqual(
        (yield* kernel.invoke(memorySearch, { query: 'gateway' })).map(hit => hit.note.id),
        [note.id],
      )
      const missing = yield* Effect.flip(kernel.invoke(memoryArchive, { ids: ['nope'] }))
      assert.strictEqual(missing._tag, 'MemoryNoteNotFound')
    }).pipe(Effect.provide(database)),
  )
})

describe('memory proposals', () => {
  it.live('a proposal changes nothing until a person applies it, item by item', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const old = yield* addNote(kernel, {
        scope: 'personal',
        kind: 'feedback',
        text: 'Always run the whole test suite before every commit, no matter how small.',
      })
      const stale = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'The queue lives in plugins/legacy-queue.' })
      const left = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Lint with oxlint.' })

      const proposal = yield* kernel
        .invoke(memoryPropose, {
          title: 'Purify feedback',
          source: 'purify',
          items: [
            { action: 'shorten', notes: [old.id], text: 'Run the focused tests before a commit.', reason: 'Shorter, same rule.' },
            { action: 'archive', notes: [stale.id], reason: 'plugins/legacy-queue no longer exists.' },
            { action: 'archive', notes: [left.id], reason: 'Obvious from the repository.' },
          ],
        })
        .pipe(withInvocation(agent('agent:purifier')))
      assert.strictEqual(proposal.proposedBy.kind, 'agent', 'an agent may propose')
      assert.deepStrictEqual(
        proposal.items.map(item => item.state),
        ['pending', 'pending', 'pending'],
      )
      assert.strictEqual(proposal.items[0]?.before[0]?.text, old.text, 'each item keeps the text it was proposed against')
      assert.strictEqual((yield* kernel.invoke(memoryList, {})).length, 3, 'proposing changes no note')

      const preview = yield* kernel.invoke(memoryApply, { proposal: proposal.id })
      assert.isTrue(preview.preview, 'apply without items or all is a preview')
      assert.strictEqual(preview.applied, 0)
      assert.strictEqual((yield* kernel.invoke(memoryList, {})).length, 3)

      const refused = yield* Effect.flip(kernel.invoke(memoryApply, { proposal: proposal.id, all: true }).pipe(withInvocation(agent('agent:purifier'))))
      assert.strictEqual(refused._tag, 'MemoryApplyRefused', 'only a person applies a proposal')

      const [first, second, third] = proposal.items
      if (first === undefined || second === undefined || third === undefined) return assert.fail('three items')
      // The CLI's --yes sends `all` with every call: picked items still win over it.
      const applied = yield* kernel
        .invoke(memoryApply, { proposal: proposal.id, items: [first.id, second.id], all: true })
        .pipe(withInvocation(alice('notrecode')))
      assert.strictEqual(applied.applied, 2)
      assert.deepStrictEqual(
        applied.proposal.items.map(item => item.state),
        ['applied', 'applied', 'pending'],
      )

      const active = yield* kernel.invoke(memoryList, {})
      assert.include(
        active.map(note => note.text),
        'Run the focused tests before a commit.',
        'a shorten writes the new text as a new note',
      )
      const archived = yield* kernel.invoke(memoryList, { status: 'archived' })
      assert.sameMembers(
        archived.map(note => note.id),
        [old.id, stale.id],
        'the shortened note and the dropped one are archived, never deleted',
      )
      assert.strictEqual(archived.find(note => note.id === old.id)?.supersededBy, applied.proposal.items[0]?.result ?? undefined)

      const dismissed = yield* kernel.invoke(memoryDismiss, { proposal: proposal.id })
      assert.deepStrictEqual(
        dismissed.items.map(item => item.state),
        ['applied', 'applied', 'skipped'],
      )
      assert.deepStrictEqual(yield* kernel.invoke(memoryProposals, {}), [], 'a proposal with nothing pending leaves the open list')
      assert.strictEqual((yield* kernel.invoke(memoryProposals, { state: 'all' })).length, 1)
    }).pipe(Effect.provide(database)),
  )

  it.live('an item whose note changed since the proposal is marked stale and left alone', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const note = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Builds run on the old runner.' })
      const proposal = yield* kernel.invoke(memoryPropose, {
        title: 'Clean',
        items: [{ action: 'rewrite', notes: [note.id], text: 'Builds run on the fleet runner.', reason: 'Runner moved.' }],
      })
      yield* kernel.invoke(memoryArchive, { ids: [note.id] })
      const result = yield* kernel.invoke(memoryApply, { proposal: proposal.id, all: true })
      assert.strictEqual(result.applied, 0)
      assert.strictEqual(result.stale, 1)
      assert.strictEqual(result.proposal.items[0]?.state, 'stale')
      assert.deepStrictEqual(yield* kernel.invoke(memoryList, {}), [], 'nothing was written over the changed note')
    }).pipe(Effect.provide(database)),
  )

  it.live('a merge writes one note and archives its sources', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const a = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Use pnpm 12.' })
      const b = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Use exact versions.' })
      const proposal = yield* kernel.invoke(memoryPropose, {
        title: 'Merge',
        items: [{ action: 'merge', notes: [a.id, b.id], text: 'Use pnpm 12 with exact versions.', reason: 'One rule.' }],
      })
      const invalid = yield* Effect.flip(
        kernel.invoke(memoryPropose, { title: 'Bad', items: [{ action: 'merge', notes: [a.id], text: 'x y z', reason: 'r' }] }),
      )
      assert.strictEqual(invalid._tag, 'MemoryProposalInvalid', 'a merge needs two notes')
      const result = yield* kernel.invoke(memoryApply, { proposal: proposal.id, all: true })
      assert.strictEqual(result.applied, 1)
      assert.deepStrictEqual(
        (yield* kernel.invoke(memoryList, {})).map(note => note.text),
        ['Use pnpm 12 with exact versions.'],
      )
      assert.sameMembers(
        (yield* kernel.invoke(memoryList, { status: 'archived' })).map(note => note.id),
        [a.id, b.id],
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('memory.clean proposes archiving replaced notes and duplicates, and shortening long ones, without changing a note', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const older = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Staging deploys from the main branch every night.' })
      const copy = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'staging deploys from the main branch every night' })
      const long = yield* addNote(kernel, {
        scope: 'personal',
        kind: 'feedback',
        text: `Keep answers short and lead with the evidence. ${'Explain the root cause only after the fix is proven, and keep the log in an artifact. '.repeat(6)}`,
      })
      const fresh = yield* addNote(kernel, { scope: 'project', kind: 'reference', text: 'Dashboards live at grafana.example.' })

      const { proposal } = yield* kernel.invoke(memoryClean, {})
      if (proposal === null) return assert.fail('a proposal')
      assert.strictEqual(proposal.source, 'clean')
      const byNote = new Map(proposal.items.flatMap(item => item.before.map(before => [before.id, item.action] as const)))
      assert.strictEqual(byNote.get(older.id), 'archive', 'the older copy of a duplicate is proposed for archive')
      assert.isFalse(byNote.has(copy.id), 'the newest copy stays')
      assert.strictEqual(byNote.get(long.id), 'shorten')
      assert.isFalse(byNote.has(fresh.id))
      assert.strictEqual((yield* kernel.invoke(memoryList, {})).length, 4, 'clean only proposes')

      const again = yield* kernel.invoke(memoryClean, {})
      assert.isNull(again.proposal, 'a note already in an open proposal is not proposed twice')
    }).pipe(Effect.provide(database)),
  )
})
