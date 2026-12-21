import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { AskRemoveMember, CreateOrg, LoadMembers, MembersMessage, MembersNoDeps, RemoveMember } from '../src/ui/members.ts'
import Island, { Members } from '../src/ui/members.ts'
import { membersSettingsSection } from '../src/ui-metadata.ts'

/**
 * Settings › Members (work order Q52): the section draws the same "no organization yet" state for two different facts,
 * membership is off because the installation has no organization, and the read that would have said so was refused.
 * Only the first offers the create form; a refused read says what went wrong and offers Check again, so a policy refusal
 * can never be mistaken for a fresh installation.
 */

const refused = (message: string) => MembersMessage.Failed({ message })

const createOrganization = Locator.attr('data-members-action', 'create-organization')
const checkAgain = Locator.attr('data-members-action', 'check-again')

describe('Settings › Members: a refused read is not an empty installation', () => {
  it.effect('scene: a refused first read shows the alert and Check again, never the create form', () =>
    Effect.gen(function* () {
      const message = 'PolicyRefused: orgs.list needs a member of this installation.'
      const s = yield* HtmlScene.make(MembersNoDeps, {})
      s.resolve(LoadMembers, refused(message))

      // The section read nothing, so it cannot claim membership is off and offer to create the first organization.
      s.expect(Locator.attr('data-members-empty', '')).toBeAbsent()
      s.expect(createOrganization).toBeAbsent()
      s.expect(HtmlLocator.role('alert')).toHaveText(message)

      // The one next step is to ask the same read again; a second refusal changes neither fact.
      s.expect(checkAgain).toExist()
      s.click(checkAgain)
      s.expectExact(LoadMembers.make({ org: '' }))
      s.resolve(LoadMembers, refused(message))
      s.expect(Locator.attr('data-members-empty', '')).toBeAbsent()
      s.expect(createOrganization).toBeAbsent()
      s.expect(checkAgain).toExist()
    }),
  )

  it.effect('scene: a successful empty read takes the real empty path', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MembersNoDeps, {})
      s.resolve(LoadMembers, MembersMessage.Loaded({ enforced: false, orgs: [], org: '', members: [], roles: [] }))

      s.expect(Locator.attr('data-members-empty', '')).toExist()
      s.expect(createOrganization).toExist()
      s.expect(checkAgain).toBeAbsent()
    }),
  )

  it.effect('scene: a refused create after an empty read keeps the create form', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MembersNoDeps, {})
      s.resolve(LoadMembers, MembersMessage.Loaded({ enforced: false, orgs: [], org: '', members: [], roles: [] }))

      s.type(Locator.attr('aria-label', 'New organization id'), 'acme')
      s.click(createOrganization)
      s.resolve(CreateOrg, refused('scene'))

      // The create itself failed: the installation is still only empty, so the form stays and the user can retry it.
      s.expect(Locator.attr('data-members-empty', '')).toExist()
      s.expect(createOrganization).toExist()
      s.expect(HtmlLocator.role('alert')).toHaveText('scene')
    }),
  )
})

describe('Settings › Members: removing someone asks first', () => {
  const alice = {
    org: 'acme',
    participant: 'alice',
    name: null,
    source: 'token' as const,
    role: 'member',
    project: null,
    reportsTo: null,
    addedBy: 'local',
    addedAt: 1,
  }
  const acme = { id: 'acme', name: 'Acme', isDefault: true, createdBy: 'local', createdAt: 1 }
  const removeAlice = Locator.attr('aria-label', 'Remove alice')

  it.effect('scene: Remove asks, and only a yes removes; Cancel leaves the roster usable', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MembersNoDeps, {})
      s.resolve(LoadMembers, MembersMessage.Loaded({ enforced: true, orgs: [acme], org: 'acme', members: [alice], roles: [] }))

      s.click(removeAlice)
      s.expectExact(AskRemoveMember.make({ org: 'acme', participant: 'alice' }))
      s.resolve(AskRemoveMember, MembersMessage.Cancelled())

      s.click(removeAlice)
      s.expectExact(AskRemoveMember.make({ org: 'acme', participant: 'alice' }))
      s.resolve(AskRemoveMember, MembersMessage.RemoveConfirmed({ org: 'acme', participant: 'alice' }))
      s.expectExact(RemoveMember.make({ org: 'acme', participant: 'alice' }))
      s.resolve(RemoveMember, MembersMessage.Changed())
      s.expectExact(LoadMembers.make({ org: 'acme' }))
      s.resolve(LoadMembers, MembersMessage.Loaded({ enforced: true, orgs: [acme], org: 'acme', members: [], roles: [] }))
    }),
  )
})

describe('Settings › Members is the members plugin’s own Settings section', () => {
  it('is listed by the plugin and drawn by its island', () => {
    assert.deepInclude(membersSettingsSection, { plugin: 'members', id: 'members', group: 'harness' })
    assert.deepStrictEqual(membersSettingsSection.source, { _tag: 'Island', module: '@notrecode/members/ui/members' })
    assert.strictEqual(Island.component, Members)
  })

  // Writing-plugins rule 7: the Settings dialog and a Settings tab are two instances; each keeps its own read.
  it.effect('two instances keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(MembersNoDeps, {})
      const second = yield* HtmlScene.make(MembersNoDeps, {})
      first.resolve(LoadMembers, MembersMessage.Failed({ message: 'boom' }))
      second.resolve(LoadMembers, MembersMessage.Loaded({ enforced: false, orgs: [], org: '', members: [], roles: [] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('data-members-empty', '')).toBeAbsent()
      second.expect(Locator.attr('data-members-empty', '')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
