import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadSaved, SavedMessage, SavedNoDeps, savedUrl } from '../src/ui/saved.ts'

describe('Saved cards', () => {
  it.effect('cards that could not be read say why, and Retry reads them again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SavedNoDeps, {})
      s.resolve(savedUrl.reading, savedUrl.defaults).resolve(LoadSaved, SavedMessage.ReadFailed({ message: 'boom' }))
      s.expect(HtmlLocator.role('alert')).toHaveText(/^Couldn’t read the saved cards\. Nothing was removed\.\s*Boom\.\s*Retry$/u)
      s.click(HtmlLocator.role('button', { name: 'Retry' })).expectExact(LoadSaved.make({ search: '' }))
      s.expect(HtmlLocator.role('alert')).toBeAbsent()
      s.resolve(LoadSaved, SavedMessage.ReadFailed({ message: 'boom' }))
    }),
  )
})
