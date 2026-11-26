import { describe, it } from '@effect/vitest'
import { Scene } from 'foldkit/test'
import { body } from '../src/web/views/profiles-body.ts'
import type { Message, Model } from '../src/web/views/profiles.ts'

/**
 * Settings › Profile's headline (QA #19): a refused `profiles.list` used to read "The defaults (minimal): no profile
 * applies here", which is a claim about the installation the page never got to make. The headline only names the
 * defaults once a list came back with no active profile; a refusal says the read failed and the alert below carries the
 * server's reason.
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
  Scene.scene<Model, Message>({ update: given => ({ model: given }), view }, Scene.given(given), ...steps)

describe('web: Settings › Profile', () => {
  it('a refused profiles.list says the read failed instead of claiming no profile applies', () => {
    scene(
      model({ error: 'OperationDenied: the server does not expose profiles.list' }),
      Scene.expect(Scene.text('The active profile could not be read; the profiles are not shown.')).toExist(),
      Scene.expect(Scene.text('The defaults (minimal): no profile applies here.')).not.toExist(),
      Scene.expect(Scene.text('Reading profiles…')).not.toExist(),
    )
  })

  it('a list that answered with no active profile names the defaults', () => {
    scene(
      model({ list: { active: null, chosen: false, profiles: [] } }),
      Scene.expect(Scene.text('The defaults (minimal): no profile applies here.')).toExist(),
      Scene.expect(Scene.text('Reading profiles…')).not.toExist(),
    )
  })

  it('a list that answered names the active profile and where it came from', () => {
    scene(
      model({
        list: {
          active: { name: 'alex', selectedBy: 'installation', source: 'home' },
          chosen: true,
          profiles: [{ name: 'alex', description: '', source: 'home', active: true, shadowed: false }],
        },
      }),
      Scene.expect(Scene.text('alex, the installation default.')).toExist(),
      Scene.expect(Scene.selector('#profile-active')).toHaveAttr('data-active-profile', 'alex'),
    )
  })

  it('names the flag and the environment when they chose the profile', () => {
    scene(
      model({
        list: {
          active: { name: 'alex', selectedBy: 'invocation', source: 'home' },
          chosen: true,
          profiles: [{ name: 'alex', description: '', source: 'home', active: true, shadowed: false }],
        },
      }),
      Scene.expect(Scene.text('alex, chosen with --profile or MAOCODE_PROFILE.')).toExist(),
    )
  })
})
