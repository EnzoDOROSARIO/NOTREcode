// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { SelectField, SelectFieldEvents } from '@maocode/web-plugin/select-field'
import { Effect } from 'effect'
import {
  CreateProfile,
  LoadProfiles,
  type ProfileList,
  type ProfileRow,
  ProfilesEvents,
  ProfilesMessage,
  ProfilesNoDeps,
  UseProfile,
} from '../src/web/views/profiles-component.ts'
import { ChromeParts, type ProfileLook, ProfilesMessage as Message } from '../src/web/shell/chrome-parts.ts'

/**
 * Settings › Profile as scenes: one row per profile with the active one marked, `Use` asking for exactly that profile,
 * `Back to the defaults` asking for a clear, the Create form asking for exactly the name, description and starting point
 * it was given, and a refused read saying so instead of claiming the defaults apply. Every read and every switch reports
 * the look the page applies, so the page repaints from one event either way.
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

  it.effect('scene: Create asks for exactly the name, the description and where it starts from, then the new row is listed', () =>
    Effect.gen(function* () {
      const newcomer = row('newcomer', { description: 'My work account' })
      const after = listOf([newcomer, tester, minimal], { name: 'tester', selectedBy: 'installation', source: 'home' })
      const notice = 'Try it once with `mao --profile newcomer …`; make it your default with `mao profiles use newcomer`.'
      const s = yield* HtmlScene.make(ProfilesNoDeps, {})
      s.resolve(LoadProfiles, ProfilesMessage.Loaded({ list: underTest, look: testersLook }))
        .emitted(ProfilesEvents.Switched({ list: underTest, look: testersLook }))
        .type(byId('profile-create-name'), 'newcomer')
        .type(byId('profile-create-description'), 'My work account')
        // Starting from the settings this page is looking at: the install's own plugin switches and approval mode.
        .childEmit(SelectField, 'profile-create-from', SelectFieldEvents.Changed({ value: 'current' }))
        .click(byId('profile-create'))
        .expectExact(CreateProfile.make({ name: 'newcomer', description: 'My work account', fromCurrent: true }))
        .resolve(CreateProfile, ProfilesMessage.Created({ notice, list: after, look: testersLook }))
        .expect(byId('profile-create-notice'))
        .toHaveText(notice)
        .expect(Locator.attr('data-profile', 'newcomer'))
        .toHaveText('newcomerMy work accountIn your homeUse')
        // The fields the person filled are free for the next profile; the starting point they picked stays.
        .expect(byId('profile-create-name'))
        .toHaveValue('')
        .expect(byId('profile-create-description'))
        .toHaveValue('')
        .type(byId('profile-create-name'), 'second')
        .click(byId('profile-create'))
        .expectExact(CreateProfile.make({ name: 'second', description: '', fromCurrent: true }))
        .resolve(CreateProfile, ProfilesMessage.Created({ notice, list: after, look: testersLook }))
    }),
  )

  it.effect('scene: a blank name cannot be created, and a name alone starts from the defaults', () =>
    Effect.gen(function* () {
      const blank = yield* HtmlScene.make(ProfilesNoDeps, {})
      blank
        .resolve(LoadProfiles, ProfilesMessage.Loaded({ list: underTest, look: testersLook }))
        .emitted(ProfilesEvents.Switched({ list: underTest, look: testersLook }))
        .expect(byId('profile-create'))
        .toBeDisabled()
        .type(byId('profile-create-name'), '   ')
        .expect(byId('profile-create'))
        .toBeDisabled()
      // A disabled button sends nothing, so a blank name can reach no command at all.

      const named = yield* HtmlScene.make(ProfilesNoDeps, {})
      named
        .resolve(LoadProfiles, ProfilesMessage.Loaded({ list: underTest, look: testersLook }))
        .emitted(ProfilesEvents.Switched({ list: underTest, look: testersLook }))
        .type(byId('profile-create-name'), '  newcomer  ')
        .click(byId('profile-create'))
        .expectExact(CreateProfile.make({ name: 'newcomer', description: '', fromCurrent: false }))
        .resolve(CreateProfile, ProfilesMessage.Created({ notice: 'Created newcomer.', list: underTest, look: testersLook }))
    }),
  )

  it.effect('scene: a refused profiles.create says why and keeps what was typed, so it can be corrected', () =>
    Effect.gen(function* () {
      const reason = 'ProfileRefused: a profile named minimal is a built-in profile'
      const s = yield* HtmlScene.make(ProfilesNoDeps, {})
      s.resolve(LoadProfiles, ProfilesMessage.Loaded({ list: underTest, look: testersLook }))
        .emitted(ProfilesEvents.Switched({ list: underTest, look: testersLook }))
        .type(byId('profile-create-name'), 'minimal')
        .click(byId('profile-create'))
        .resolve(CreateProfile, ProfilesMessage.Failed({ message: reason }))
        .expect(byId('profile-create-name'))
        .toHaveValue('minimal')
        .expect(HtmlLocator.role('alert'))
        .toHaveText(reason)
        .expect(byId('profile-create'))
        .toBeDisabled(false)
    }),
  )
})

/**
 * The page's side of Settings › Profile is a host and the active profile's look, which its theme and layout
 * subscriptions apply: the rows, the badge and the switch live in the island, and a read of its own would show a second,
 * disagreeing answer.
 */
describe('Profiles: the page keeps only the look', () => {
  it('a switch the island reports hands the page the look, and nothing else', () => {
    // The update is the shell's own: it returns the next Model and starts no Command.
    assert.deepStrictEqual(ChromeParts.profilesUpdate({ look: lookOf(null) }, Message.Loaded({ look: testersLook })), { look: testersLook })
  })

  it('the chunk arriving changes nothing but which view the page draws', () => {
    const shown = { look: testersLook }
    assert.strictEqual(ChromeParts.profilesUpdate(shown, Message.Ready()), shown)
  })
})
