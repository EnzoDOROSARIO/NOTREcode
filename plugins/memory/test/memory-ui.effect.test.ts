import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Note, SearchHit } from '../src/contracts.ts'
import { Effect } from 'effect'
import { AddNote, AskForget, Forget, LoadNotes, MemoryMessage, MemoryNoDeps, memoryUrl, Search } from '../src/ui/memory.ts'
import Island, { Memory } from '../src/ui/memory.ts'
import { memorySettingsSection } from '../src/ui-metadata.ts'

/**
 * Memory (`plans/work/ui-parity.md` §4.6): the stored notes (`memory.list`), ranked search (`memory.search`), the note form
 * (`memory.note`) and Forget behind a confirmation (`memory.forget`). Fixed data here, the real store in
 * `islands.system.test.ts`.
 */

const note = (id: string, over: Partial<Note> = {}): Note => ({
  id,
  scope: 'project',
  kind: 'project',
  text: 'Use pnpm, not npm, in this repository.',
  tags: [],
  project: '/work/maocode',
  thread: null,
  redactions: 0,
  createdAt: 1_766_000_000_000,
  ...over,
})

const hit = (noteValue: Note, score: number): SearchHit => ({ note: noteValue, score })

const button = (name: string) => HtmlLocator.role('button', { name })
const inNote = (id: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-note', id), locator)
const loaded = (notes: ReadonlyArray<Note>) => MemoryMessage.Loaded({ notes: [...notes] })

describe('Memory on Effect UI', () => {
  it.effect('scene: with no note it says so, and the form adds the first one with its scope and kind', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      s.resolve(LoadNotes, loaded([]))
        .expect(Locator.text('No note stored yet.'))
        .toExist()
        .type(Locator.attr('id', 'memory-text'), 'A future thread should not rediscover this.')
        .click(button('feedback'))
        .click(button('personal'))
        .click(button('Add note'))
        .expectExact(AddNote.make({ scope: 'personal', kind: 'feedback', text: 'A future thread should not rediscover this.' }))
        .resolve(AddNote, MemoryMessage.Saved({ note: note('n1', { scope: 'personal', kind: 'feedback' }) }))
        .expect(Locator.text('Saved the note.'))
        .toExist()
        .expectExact(LoadNotes)
        .resolve(LoadNotes, loaded([note('n1', { scope: 'personal', kind: 'feedback' })]))
        .expect(Locator.attr('data-note', 'n1'))
        .toExist()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      s.resolve(LoadNotes, MemoryMessage.Failed({ message: 'MemoryStorageFailure: the notes table could not be read — check the SQLite file' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('MemoryStorageFailure: the notes table could not be read — check the SQLite file')
        .expect(Locator.text('No note stored yet.'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a note names its kind, its scope, its text and its moment, and Forget asks before deleting it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      s.resolve(LoadNotes, loaded([note('n1', { tags: ['pnpm', 'packages'], redactions: 1 })]))
        .expect(inNote('n1', Locator.text('project')))
        .toExist()
        .expect(inNote('n1', Locator.text('Use pnpm, not npm, in this repository.')))
        .toExist()
        .expect(inNote('n1', Locator.text('2025-12-17 19:33')))
        .toExist()
        .expect(inNote('n1', Locator.text('pnpm, packages')))
        .toExist()
        .expect(inNote('n1', Locator.text('1 redaction(s)')))
        .toExist()
        .click(inNote('n1', button('Forget')))
        .expectExact(AskForget.make({ id: 'n1' }))
        .resolve(AskForget, MemoryMessage.Confirmed({ id: 'n1' }))
        .expectExact(Forget.make({ id: 'n1' }))
        .resolve(Forget, MemoryMessage.Forgotten({ id: 'n1', forgotten: true }))
        .expect(Locator.text('Forgot the note.'))
        .toExist()
        .expectExact(LoadNotes)
        .resolve(LoadNotes, loaded([]))
        .expect(Locator.text('No note stored yet.'))
        .toExist()
    }),
  )

  it.effect('scene: a search asks by its words and shows each hit with its score, and Show newest goes back to the list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      s.resolve(LoadNotes, loaded([note('n1')]))
        .type(Locator.attr('id', 'memory-search'), 'pnpm')
        .resolve(memoryUrl.writing, undefined)
        .click(button('Search'))
        .expectExact(Search.make({ query: 'pnpm' }))
        .resolve(Search, MemoryMessage.Searched({ query: 'pnpm', hits: [hit(note('n1'), 12.5)] }))
        .expect(Locator.attr('data-search-hit', 'n1'))
        .toExist()
        .expect(Locator.attr('data-search-score', '12.50'))
        .toExist()
        .click(button('Show newest'))
        .expectExact(LoadNotes)
        .resolve(LoadNotes, loaded([note('n1')]))
        .expect(Locator.attr('data-search-hit', 'n1'))
        .toBeAbsent()
        .expect(Locator.attr('data-note', 'n1'))
        .toExist()
    }),
  )

  it.effect('story: the form keeps typing local until Add note, and the list is read again once it is saved', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      s.resolve(LoadNotes, loaded([]))
      s.send(MemoryMessage.TypedText({ value: 'A correction from the user.' }))
      // The search is the page's URL state: typing it writes the address bar and reads nothing yet.
      s.send(MemoryMessage.TypedQuery({ value: 'sql' }))
        .expectExact(memoryUrl.save({ q: 'sql' }))
        .resolve(memoryUrl.writing, undefined)
      assert.strictEqual(s.model.text, 'A correction from the user.')
      assert.deepStrictEqual(s.pending, [])
      s.send(MemoryMessage.ClickedAdd()).expectExact(AddNote.make({ scope: 'project', kind: 'project', text: 'A correction from the user.' }))
      s.resolve(AddNote, MemoryMessage.Saved({ note: note('n2') }))
      s.expectExact(LoadNotes)
      s.resolve(LoadNotes, loaded([note('n2')]))
      assert.strictEqual(s.model.text, '', 'a saved note leaves the field empty')
      assert.strictEqual(s.model.notes.length, 1)
    }),
  )
})

describe('Settings › Memory is the memory plugin’s own Settings section', () => {
  it('is listed by the plugin and drawn by its island', () => {
    assert.deepInclude(memorySettingsSection, { plugin: 'memory', id: 'memory', group: 'harness' })
    assert.deepStrictEqual(memorySettingsSection.source, { _tag: 'Island', module: '@maocode/memory/ui/memory' })
    assert.strictEqual(Island.component, Memory)
  })

  // Writing-plugins rule 7: the Settings dialog and a Settings tab are two instances; each keeps its own read.
  it.effect('two instances keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      const second = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      first.resolve(LoadNotes, MemoryMessage.Failed({ message: 'boom' }))
      second.resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('data-memory-empty', '')).toBeAbsent()
      second.expect(Locator.attr('data-memory-empty', '')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
