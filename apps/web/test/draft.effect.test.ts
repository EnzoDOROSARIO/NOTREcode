// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { CreateDraft, DraftEditor, DraftEvents, DraftMessage, DraftNoDeps, ListDrafts } from '../src/web/views/draft-component.ts'

/**
 * The `draft` panel as an Effect UI component: without a draft it lists the shared drafts and starts one; with one it
 * draws the title and text fields the editor Mount binds to the draft's Yjs document (`draft-sync.ts`), so typing never
 * round-trips through the Model, and the status the binding reports.
 */

const summary = (id: string, title: string, characters: number) => ({ id, title, characters })

const field = Locator.attr('data-draft-text', '')

describe('web: the shared-draft panel', () => {
  it.effect('the picker with no draft offers New draft, which starts one and opens it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DraftNoDeps, { draftId: '', title: '' })
      s.expectExact(ListDrafts.make({}))
      s.resolve(ListDrafts, DraftMessage.Listed({ drafts: [] }))
      s.expect(Locator.attr('data-draft-picker', ''))
        .toExist()
        .expect(Locator.text('No shared drafts yet.'))
        .toExist()
        .expect(HtmlLocator.role('button', { name: 'New draft' }))
        .toHaveCount(1)
      s.click(HtmlLocator.role('button', { name: 'New draft' }))
      s.expectExact(CreateDraft.make({}))
      s.resolve(CreateDraft, DraftMessage.Created({ draftId: 'd9', title: 'Untitled draft' })).emitted(
        DraftEvents.Chose({ draftId: 'd9', title: 'Untitled draft' }),
      )
    }),
  )

  it.effect('a refused create says why in the picker', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DraftNoDeps, { draftId: '', title: '' })
      s.resolve(ListDrafts, DraftMessage.Listed({ drafts: [] }))
      s.click(Locator.attr('id', 'draft-new'))
      s.resolve(CreateDraft, DraftMessage.Failed({ message: 'scene' }))
      s.expect(HtmlLocator.role('alert')).toHaveText('scene')
    }),
  )

  it.effect('the drafts are rows; picking one opens it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DraftNoDeps, { draftId: '', title: '' })
      s.resolve(ListDrafts, DraftMessage.Listed({ drafts: [summary('d1', 'Parser plan', 42), summary('d2', 'Release notes', 7)] }))
      s.expect(Locator.attr('data-draft-pick', 'd1'))
        .toHaveText(/Parser plan.*42 chars/u)
        .expect(Locator.attr('id', 'drafts-empty'))
        .toBeAbsent()
        .expect(HtmlLocator.role('button', { name: 'New draft' }))
        .toHaveCount(1)
      s.click(Locator.attr('data-draft-pick', 'd2')).emitted(DraftEvents.Chose({ draftId: 'd2', title: 'Release notes' }))
    }),
  )

  it.effect('an open draft binds its fields, reads only while connecting, then follows what the binding reports', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DraftNoDeps, { draftId: 'd1', title: 'Parser plan' })
      s.expectMount(DraftEditor({ draftId: 'd1' }))
      s.expect(Locator.attr('data-draft', 'd1'))
        .toExist()
        .expect(Locator.attr('data-draft-status', 'connecting'))
        .toHaveText('Connecting · 0')
        .expect(field)
        .toHaveAttribute('readonly')
        .expect(field)
        .toHaveAttribute('aria-label', 'Parser plan text')
        .expect(Locator.attr('data-draft-title', ''))
        .toHaveAttribute('placeholder', 'Parser plan')
      s.mounted(DraftEditor, { _tag: 'Synced', title: 'Parser plan v2', characters: 12, seq: 1, draft: undefined })
      s.expect(Locator.attr('data-draft-status', 'live'))
        .toHaveText('Live · 12')
        .expect(field)
        .toHaveAttribute('readonly', false)
        .expect(field)
        .toHaveAttribute('aria-label', 'Parser plan v2 text')
      s.mounted(DraftEditor, { _tag: 'Saving', saving: true })
      s.expect(Locator.attr('data-draft-status', 'saving')).toHaveText('Saving · 12')
      s.mounted(DraftEditor, { _tag: 'Synced', title: 'Parser plan v2', characters: 13, seq: 1, draft: undefined })
      s.expect(Locator.attr('data-draft-status', 'saving')).toHaveText('Saving · 13')
      s.mounted(DraftEditor, { _tag: 'Saving', saving: false })
      s.expect(Locator.attr('data-draft-status', 'live')).toExist()
      s.mounted(DraftEditor, { _tag: 'Failed', message: 'The draft could not be saved.' })
      s.expect(HtmlLocator.role('alert')).toHaveText('The draft could not be saved.')
      s.mounted(DraftEditor, { _tag: 'Removed' })
      s.expect(Locator.attr('data-draft-status', 'removed')).toHaveText('Deleted · 13').expect(field).toHaveAttribute('readonly')
      s.mounted(DraftEditor, { _tag: 'Saving', saving: true })
      s.expect(Locator.attr('data-draft-status', 'removed')).toExist()
    }),
  )
})
