// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { DraftMessage, DraftNoDeps, ListDrafts } from '../src/web/views/draft-component.ts'

describe('web: shared draft list states', () => {
  it.effect('scene: before drafts.list answers, the picker reads instead of claiming none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DraftNoDeps, { draftId: '', title: '' })
      s.expect(Locator.attr('id', 'drafts-empty')).toBeAbsent()
      s.expect(Locator.attr('id', 'drafts-reading')).toHaveText('Reading shared drafts…')
      s.resolve(ListDrafts, DraftMessage.Listed({ drafts: [] }))
    }),
  )

  it.effect('scene: a refused list alerts and Retry reads it again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DraftNoDeps, { draftId: '', title: '' })
      s.resolve(ListDrafts, DraftMessage.Failed({ message: 'drafts.list failed: the store is locked' }))
      s.expect(Locator.attr('id', 'drafts-empty')).toBeAbsent()
      s.expect(HtmlLocator.role('alert')).toHaveText('drafts.list failed: the store is locked')
      s.click(Locator.attr('id', 'drafts-retry'))
      s.expectExact(ListDrafts.make({}))
      s.resolve(ListDrafts, DraftMessage.Listed({ drafts: [] }))
      s.expect(Locator.attr('id', 'drafts-empty')).toExist()
    }),
  )
})
