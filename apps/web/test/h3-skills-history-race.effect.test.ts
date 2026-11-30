// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { SkillDetail, SkillSummary } from '@maocode/skills/contracts'
import { Effect } from 'effect'
import { LoadDetail, LoadSkills, SkillsMessage, SkillsNoDeps } from '../src/web/views/islands/skills-component.ts'

/**
 * Settings › Skills reads one skill's instructions at a time (`skills.get`), and that answer can land after the person
 * moved on: Back closed the skill, or another row's Show was pressed. The section keeps the skill it asked for apart
 * from the detail it draws (`skills-component.ts`), so a late answer or a late failure for a skill it no longer wants
 * changes nothing, and the row it waits on says it is reading rather than carrying the previous skill's instructions.
 *
 * The address bar's ownership is unchanged: `skill` still names the open skill, and a dropped answer never puts it back.
 */

/** The address bar moved, as Back and Forward move it: what the island's `popstate` subscription reads next. */
const at = (search: string) => globalThis.history.replaceState(null, '', search === '' ? '/' : `/${search}`)

/** The address bar's search as it stands. */
const search = () => globalThis.location.search

const skill = (name: string): SkillSummary => ({
  name,
  description: `${name} tells you how to do it`,
  origin: 'installed',
  path: `/home/me/.maocode/skills/${name}`,
  files: ['SKILL.md'],
  pack: null,
})

const detail = (name: string): SkillDetail => ({
  ...skill(name),
  instructions: `Write the ${name} notes first.`,
  contents: null,
})

const loaded = (skills: ReadonlyArray<SkillSummary>) => SkillsMessage.Loaded({ skills: [...skills] })
const button = (name: string) => HtmlLocator.role('button', { name })
const inRow = (name: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-skill', name), locator)

describe('Settings › Skills follows the skill the person asked for last', () => {
  it.effect('Back before the answer lands: its instructions and its failure never reach the section', () =>
    Effect.gen(function* () {
      at('')
      const s = yield* Story.make(SkillsNoDeps, {})
      s.resolve(LoadSkills, loaded([skill('alpha'), skill('beta')]))
        .send(SkillsMessage.ClickedShow({ name: 'alpha' }))
        .expectExact(LoadDetail.make({ name: 'alpha' }))
        // The read is in flight when Back moves the address bar: the section is told so before `skills.get` answered.
        .keepPending(LoadDetail)
      assert.include(search(), 'skill=alpha', 'Show puts the open skill in the address bar')

      at('')
      s.send(SkillsMessage.OpenedByUrl({ query: '', name: '' }))
      assert.isNull(s.model.detail)

      // The answer for the skill Back closed arrives anyway: it is not the skill asked for now, so it is dropped.
      s.resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('alpha') }))
      assert.isNull(s.model.detail, 'a closed skill’s late instructions stay out of the section')
      assert.strictEqual(search(), '', 'the dropped answer did not put the skill back in the address bar')

      // Its failure is dropped too: the section shows no error about a skill it is not showing.
      s.send(SkillsMessage.FailedDetail({ name: 'alpha', message: 'SkillsStorageFailure: the skill folder could not be read' }))
      assert.strictEqual(s.model.error, '', 'a closed skill’s late failure is not the section’s error')
    }),
  )

  it.effect('a second Show wins: the first skill’s answer, arriving later, is not drawn', () =>
    Effect.gen(function* () {
      at('')
      const s = yield* Story.make(SkillsNoDeps, {})
      s.resolve(LoadSkills, loaded([skill('alpha'), skill('beta')]))
        .send(SkillsMessage.ClickedShow({ name: 'alpha' }))
        .expectExact(LoadDetail.make({ name: 'alpha' }))
        .keepPending(LoadDetail)
        .send(SkillsMessage.ClickedShow({ name: 'beta' }))
        .expectHas(LoadDetail.make({ name: 'beta' }))
      assert.strictEqual(s.model.requested, 'beta', 'the section waits on the skill asked for last')

      // A's answer lands first, while the section waits on B: nothing is drawn for A.
      s.resolve(LoadDetail.make({ name: 'alpha' }), SkillsMessage.LoadedDetail({ detail: detail('alpha') }))
      const early = s.model.detail
      assert.isNull(early, 'the earlier skill’s answer is not the one the section waits on')
      s.resolve(LoadDetail.make({ name: 'beta' }), SkillsMessage.LoadedDetail({ detail: detail('beta') }))
      assert.strictEqual(s.model.detail?.name, 'beta')
    }),
  )

  it.effect('scene: a second Show replaces the first skill’s instructions with its own reading row', () =>
    Effect.gen(function* () {
      at('')
      const s = yield* HtmlScene.make(SkillsNoDeps, {})
      s.resolve(LoadSkills, loaded([skill('alpha'), skill('beta')]))
        .click(inRow('alpha', button('Show')))
        .expectExact(LoadDetail.make({ name: 'alpha' }))
        .resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('alpha') }))
        .expect(Locator.text('Write the alpha notes first.'))
        .toExist()
        // The next Show names the row it reads and drops the instructions it replaces: no stale instructions while it waits.
        .click(inRow('beta', button('Show')))
        .expectHas(LoadDetail.make({ name: 'beta' }))
        .expect(Locator.attr('data-skill-loading', 'beta'))
        .toExist()
        .expect(Locator.text('Write the alpha notes first.'))
        .toBeAbsent()
        .resolve(LoadDetail.make({ name: 'beta' }), SkillsMessage.LoadedDetail({ detail: detail('beta') }))
        .expect(Locator.attr('data-skill-detail', 'beta'))
        .toExist()
        .expect(Locator.text('Write the beta notes first.'))
        .toExist()
        .expect(Locator.attr('data-skill-loading'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an answer for the skill Back closed draws nothing, not even a reading row', () =>
    Effect.gen(function* () {
      at('')
      const s = yield* HtmlScene.make(SkillsNoDeps, {})
      s.resolve(LoadSkills, loaded([skill('alpha')]))
        .click(inRow('alpha', button('Show')))
        .expectExact(LoadDetail.make({ name: 'alpha' }))
        .keepPending(LoadDetail)
      // Back: the address bar names no skill, and the section's popstate subscription is what tells it.
      at('')
      s.subscription('skillsUrl', SkillsMessage.OpenedByUrl({ query: '', name: '' }))
        .expect(Locator.attr('data-skill-loading'))
        .toBeAbsent()
        .expect(Locator.attr('data-skill-detail'))
        .toBeAbsent()
        // The answer arrives anyway: nothing is drawn, and no error names a skill the section left.
        .resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('alpha') }))
        .expect(Locator.attr('data-skill-detail'))
        .toBeAbsent()
        .expect(Locator.text('Write the alpha notes first.'))
        .toBeAbsent()
        .expect(HtmlLocator.role('alert'))
        .toBeAbsent()
    }),
  )
})
