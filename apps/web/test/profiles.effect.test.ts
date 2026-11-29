// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadProfiles, ProfilesEvents, ProfilesMessage, ProfilesNoDeps, UseProfile } from '../src/web/views/profiles-component.ts'
import type { ProfileList, ProfileLook, ProfileRow } from '../src/web/views/profiles.ts'

/**
 * Settings › Profile as scenes: one row per profile with the active one marked, `Use` asking for exactly that profile,
 * `Back to the defaults` asking for a clear, and a refused read saying so instead of claiming the defaults apply. Every
 * read and every switch reports the look the page applies, so the page repaints from one event either way.
 */

const row = (name: string, patch: Partial<ProfileRow> = {}): ProfileRow => ({
  name,
  description: '',
  source: 'home',
  active: false,
  shadowed: false,
  ...patch,
})

const lookOf = (profile: string | null, theme: string | null = null, layout: string | null = null): ProfileLook => ({
  profile,
  theme,
  layout,
})

const listOf = (profiles: ReadonlyArray<ProfileRow>, active: ProfileList['active']): ProfileList => ({
  active,
  chosen: active !== null,
  profiles,
})

const tester = row('tester', { active: true, description: 'My work account' })
const minimal = row('minimal', { source: 'builtin' })
const underTest = listOf([tester, minimal], { name: 'tester', selectedBy: 'installation', source: 'home' })
const testersLook = lookOf('tester', 'dusk', 'focus')

const byId = (id: string) => Locator.attr('id', id)

describe('Profiles on Effect UI', () => {
  it.effect('scene: every profile is a row, the active one is marked, and opening the panel only reads', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProfilesNoDeps, {})
      s.expectExact(LoadProfiles.make({}))
      s.resolve(LoadProfiles, ProfilesMessage.Loaded({ list: underTest, look: testersLook }))
        .emitted(ProfilesEvents.Switched({ list: underTest, look: testersLook }))
        .expect(byId('profile-active'))
        .toHaveAttribute('data-active-profile', 'tester')
        .expect(byId('profile-active'))
        .toHaveText('tester, the installation default.')
        .expect(Locator.text('Theme dusk · layout focus from the profile.'))
        .toExist()
        .expect(Locator.attr('data-profile', 'tester'))
        .toHaveAttribute('data-active', 'true')
        .expect(Locator.attr('data-profile', 'tester'))
        .toHaveText('testerMy work accountIn your homeActive')
        .expect(Locator.attr('data-profile', 'minimal'))
        .toHaveAttribute('data-active', 'false')
        .expect(Locator.attr('data-profile', 'minimal'))
        .toHaveText('minimalBuilt inUse')
        .expect(byId('profile-use-minimal'))
        .toHaveAttribute('aria-label', 'Use the minimal profile')
        .expect(byId('profile-clear'))
        .toExist()
      // Opening the view reads and switches nothing else.
      s.expectNone()
    }),
  )

  it.effect('scene: Use asks for exactly that profile, then the badge and the page follow it', () =>
    Effect.gen(function* () {
      const switched = listOf([row('tester'), row('minimal', { source: 'builtin', active: true })], {
        name: 'minimal',
        selectedBy: 'installation',
        source: 'builtin',
      })
      const minimalLook = lookOf('minimal')
      const s = yield* HtmlScene.make(ProfilesNoDeps, {})
      s.resolve(LoadProfiles, ProfilesMessage.Loaded({ list: underTest, look: testersLook }))
        .emitted(ProfilesEvents.Switched({ list: underTest, look: testersLook }))
        .click(byId('profile-use-minimal'))
        .expectExact(UseProfile.make({ name: 'minimal' }))
        .resolve(UseProfile, ProfilesMessage.Used({ notice: 'Switched to minimal.', list: switched, look: minimalLook }))
        .emitted(ProfilesEvents.Switched({ list: switched, look: minimalLook }))
        .expect(Locator.text('Switched to minimal.'))
        .toExist()
        .expect(byId('profile-active'))
        .toHaveAttribute('data-active-profile', 'minimal')
        .expect(byId('profile-use-tester'))
        .toExist()
        .expect(byId('profile-use-minimal'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Back to the defaults clears the profile, and the headline says the defaults apply', () =>
    Effect.gen(function* () {
      const defaults = listOf([row('tester'), row('minimal', { source: 'builtin' })], null)
      const noLook = lookOf(null)
      const s = yield* HtmlScene.make(ProfilesNoDeps, {})
      s.resolve(LoadProfiles, ProfilesMessage.Loaded({ list: underTest, look: testersLook }))
        .emitted(ProfilesEvents.Switched({ list: underTest, look: testersLook }))
        .click(byId('profile-clear'))
        .expectExact(UseProfile.make({ name: null }))
        .resolve(UseProfile, ProfilesMessage.Used({ notice: 'Back to the defaults.', list: defaults, look: noLook }))
        .emitted(ProfilesEvents.Switched({ list: defaults, look: noLook }))
        .expect(byId('profile-active'))
        .toHaveText('The defaults (minimal): no profile applies here.')
        .expect(byId('profile-active'))
        .toHaveAttribute('data-active-profile', '')
        .expect(byId('profile-clear'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a refused profiles.list says the read failed instead of claiming no profile applies', () =>
    Effect.gen(function* () {
      const reason = 'OperationDenied: the server does not expose profiles.list'
      const s = yield* HtmlScene.make(ProfilesNoDeps, {})
      s.resolve(LoadProfiles, ProfilesMessage.Failed({ message: reason }))
        .expect(byId('profile-active'))
        .toHaveText('The active profile could not be read; the profiles are not shown.')
        .expect(Locator.text('The defaults (minimal): no profile applies here.'))
        .toBeAbsent()
        .expect(Locator.text('Reading profiles…'))
        .toBeAbsent()
        .expect(HtmlLocator.role('alert'))
        .toHaveText(reason)
    }),
  )

  it.effect('scene: the flag and the environment are named when they chose the profile', () =>
    Effect.gen(function* () {
      const chosen = listOf([tester], { name: 'tester', selectedBy: 'invocation', source: 'home' })
      const look = lookOf('tester')
      const s = yield* HtmlScene.make(ProfilesNoDeps, {})
      s.resolve(LoadProfiles, ProfilesMessage.Loaded({ list: chosen, look }))
        .emitted(ProfilesEvents.Switched({ list: chosen, look }))
        .expect(byId('profile-active'))
        .toHaveText('tester, chosen with --profile or MAOCODE_PROFILE.')
    }),
  )
})
