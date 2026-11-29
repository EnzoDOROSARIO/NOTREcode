import { assert, describe, it } from '@effect/vitest'
import { Scene } from 'foldkit/test'
import { body, ProfilesIsland } from '../src/web/views/profiles-body.ts'
import { Message, type Model } from '../src/web/views/profiles.ts'

/**
 * Settings › Profile's Foldkit half: the body draws nothing but the island (`views/profiles-component.ts`), so the page's
 * own model keeps only what it acts on — the active profile's look, which its theme and layout subscriptions apply. The
 * rows, the badge and the switch live in the island and are proved in `profiles.effect.test.ts`.
 */

const model = (fields: Partial<Model> = {}): Model => ({
  list: null,
  look: { profile: null, theme: null, layout: null },
  busy: '',
  notice: '',
  error: '',
  ...fields,
})

const view = body.view
if (view === undefined) throw new Error('the profiles body has no view')

const scene = (given: Model, ...steps: ReadonlyArray<Scene.SceneStep<Model, Message, undefined>>) =>
  Scene.scene<Model, Message>({ update: body.update, view }, Scene.given(given), ...steps)

describe('web: Settings › Profile', () => {
  it('the body mounts the profiles island and draws no rows of its own', () => {
    scene(
      model(),
      Scene.expect(Scene.selector('#profiles-island')).toExist(),
      // The rows and the headline belong to the island: a second copy here would fight it for the same ids.
      Scene.expect(Scene.selector('#profiles')).not.toExist(),
      Scene.expect(Scene.selector('#profile-active')).not.toExist(),
      // The island reads the profiles itself; what it reports back is the one message the page takes from it.
      Scene.Mount.expectHas(ProfilesIsland),
      Scene.Mount.resolve(
        ProfilesIsland,
        Message.Loaded({ list: { active: null, chosen: false, profiles: [] }, look: { profile: null, theme: null, layout: null } }),
      ),
      Scene.expect(Scene.selector('#profiles-island')).toExist(),
    )
  })

  it('a load the island reports hands the page the look its theme and layout apply', () => {
    const list = { active: null, chosen: false, profiles: [] }
    const look = { profile: 'tester', theme: 'dusk', layout: 'focus' }
    const loaded = body.update(model(), Message.Loaded({ list, look }))
    assert.deepStrictEqual(loaded.model, { list, look, busy: '', notice: '', error: '' })
  })

  it('a load the island itself owns starts no read in the page', () => {
    // The island reads on mount; the page asking for a read again would show a second, disagreeing answer.
    const asked = body.update(model(), Message.Load())
    assert.isUndefined(asked.commands)
  })
})
