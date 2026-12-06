import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { parseChangeNotes } from '../../../plugins/plugin-manager/src/whats-new.ts'
import { WhatsNewDraft } from '../draft.ts'

/**
 * Owner round 33 item 18: What's new had one hand-written commit (2026-11-29) and nothing since. A landed change that
 * a person would notice says so in its description (`Whats-New: <plugin>: <line>`, the author's call, as a changeset
 * is); every other change writes nothing, so the panel never fills with one entry per tiny fix.
 */

const description = `feat(keep-awake): hold the machine awake while a run works

Body explaining why.

Whats-New: keep-awake: The status chip names the run holding the machine awake.
Whats-New: inbox: Mark all read heads the list.`

describe('drafting change notes from landed revisions', () => {
  it('reads one entry per Whats-New trailer and nothing from a revision without one', () => {
    assert.deepStrictEqual(WhatsNewDraft.entriesOf({ description, date: '2026-12-06' }), [
      { plugin: 'keep-awake', date: '2026-12-06', line: 'The status chip names the run holding the machine awake.' },
      { plugin: 'inbox', date: '2026-12-06', line: 'Mark all read heads the list.' },
    ])
    assert.deepStrictEqual(WhatsNewDraft.entriesOf({ description: 'fix(web): a typo\n\nWhy.', date: '2026-12-06' }), [])
  })

  it.effect('writes a new dated section newest first, reads back as notes, and a second run changes nothing', () =>
    Effect.gen(function* () {
      const existing = ['---', 'plugin: keep-awake', '---', '', '## 0.1.0 — 2026-11-29', '', '- A status chip shows while the machine is held awake.', ''].join(
        '\n',
      )
      const entries = [
        { plugin: 'keep-awake', date: '2026-12-06', line: 'The status chip names the run holding the machine awake.' },
        { plugin: 'keep-awake', date: '2026-12-04', line: 'The hold ends when the last run ends.' },
      ]
      const once = WhatsNewDraft.apply({ text: existing, plugin: 'keep-awake', version: '0.1.0', entries })
      const notes = yield* parseChangeNotes({ plugin: 'keep-awake', file: 'keep-awake.md', text: once })
      assert.deepStrictEqual(
        notes.map(note => [note.date, note.lines]),
        [
          ['2026-12-06', ['The status chip names the run holding the machine awake.']],
          ['2026-12-04', ['The hold ends when the last run ends.']],
          ['2026-11-29', ['A status chip shows while the machine is held awake.']],
        ],
      )
      assert.strictEqual(WhatsNewDraft.apply({ text: once, plugin: 'keep-awake', version: '0.1.0', entries }), once)
    }),
  )

  it.effect('starts the file of a plugin that has none, and adds a line to a section of the same day', () =>
    Effect.gen(function* () {
      const first = WhatsNewDraft.apply({
        text: undefined,
        plugin: 'inbox',
        version: '0.2.0',
        entries: [{ plugin: 'inbox', date: '2026-12-06', line: 'One.' }],
      })
      const second = WhatsNewDraft.apply({ text: first, plugin: 'inbox', version: '0.2.0', entries: [{ plugin: 'inbox', date: '2026-12-06', line: 'Two.' }] })
      const notes = yield* parseChangeNotes({ plugin: 'inbox', file: 'inbox.md', text: second })
      assert.deepStrictEqual(
        notes.map(note => [note.version, note.date, note.lines]),
        [['0.2.0', '2026-12-06', ['One.', 'Two.']]],
      )
    }),
  )
})
