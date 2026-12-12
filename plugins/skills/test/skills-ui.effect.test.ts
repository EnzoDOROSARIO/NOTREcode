import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { ImportableSkill, SkillDetail, SkillSummary } from '../src/contracts.ts'
import { Effect } from 'effect'
import {
  AskRemoveSkill,
  ImportSkill,
  LoadDetail,
  LoadImportable,
  LoadSkills,
  RemoveSkill,
  SkillsMessage,
  SkillsNoDeps,
  skillsUrl,
  FocusDrawer,
} from '../src/ui/skills.ts'
import Island, { Skills } from '../src/ui/skills.ts'
import { skillsSettingsSection } from '../src/ui-metadata.ts'

/**
 * Skills (`plans/work/ui-parity.md` §4.5): `skills.list` with Show (`skills.get`), Remove behind a confirmation, and the other
 * harnesses' folders (`skills.importable` → `skills.import`). Fixed data here, the real folders in
 * `islands.system.test.ts`.
 */

const skill = (name: string, origin: SkillSummary['origin'], over: Partial<SkillSummary> = {}): SkillSummary => ({
  name,
  description: `${name} tells you how to do it`,
  origin,
  path: `/home/me/.notrecode/skills/${name}`,
  files: ['SKILL.md'],
  pack: null,
  ...over,
})

const detail = (name: string): SkillDetail => ({
  ...skill(name, 'installed'),
  instructions: 'Run the failing test first, then make it pass.',
  contents: null,
})

const other = (name: string, status: ImportableSkill['status'], reason: string | null = null): ImportableSkill => ({
  source: 'claude',
  name,
  description: `${name} from Claude Code`,
  path: `/home/me/.claude/skills/${name}`,
  files: ['SKILL.md'],
  status,
  reason,
})

const button = (name: string) => HtmlLocator.role('button', { name })
const inRow = (name: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-skill', name), locator)
const loaded = (skills: ReadonlyArray<SkillSummary>) => SkillsMessage.Loaded({ skills: [...skills] })

describe('Skills on Effect UI', () => {
  it.effect('scene: with no skill it says so and offers the import search that names nothing yet', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      s.resolve(LoadSkills, loaded([]))
        .expect(Locator.text('No skill installed or in the project.'))
        .toExist()
        .click(button('Find skills to import'))
        .expectExact(LoadImportable)
        .resolve(LoadImportable, SkillsMessage.LoadedImportable({ importable: [other('tdd', 'new')] }))
        .expect(Locator.text('tdd from Claude Code'))
        .toExist()
        .expect(Locator.attr('data-import-status', 'new'))
        .toExist()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      s.resolve(LoadSkills, SkillsMessage.Failed({ message: 'SkillsStorageFailure: the skill folders could not be read — check their permissions' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('SkillsStorageFailure: the skill folders could not be read — check their permissions')
        .expect(Locator.text('No skill installed or in the project.'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a compact row names its source, opens a drawer with its instructions, and Remove asks there (owner r17-img13)', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      const drawer = Locator.attr('data-skill-drawer', 'tdd')
      s.resolve(LoadSkills, loaded([skill('tdd', 'installed', { pack: 'import:claude' }), skill('repo-map', 'project')]))
        .expect(inRow('tdd', Locator.attr('data-origin', 'installed')))
        .toHaveText('import:claude')
        .expect(inRow('repo-map', Locator.attr('data-origin', 'project')))
        .toHaveText('project')
        // The list is one line per skill: no folder path, file count or action button inline.
        .expect(inRow('tdd', Locator.text('/home/me/.notrecode/skills/tdd')))
        .toBeAbsent()
        .expect(inRow('tdd', button('Remove')))
        .toBeAbsent()
        .click(Locator.attr('data-skill-open', 'tdd'))
        .resolve(skillsUrl.writing, undefined)
        .expectExact(LoadDetail.make({ name: 'tdd' }))
        .expectMount(FocusDrawer({}))
        .resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('tdd') }))
        .expect(drawer)
        .toHaveAttribute('role', 'dialog')
        .expect(Locator.inside(drawer, Locator.text('/home/me/.notrecode/skills/tdd')))
        .toExist()
        .expect(Locator.inside(drawer, Locator.text('Run the failing test first, then make it pass.')))
        .toExist()
        .click(Locator.inside(drawer, button('Remove')))
        .expectExact(AskRemoveSkill.make({ name: 'tdd' }))
        .resolve(AskRemoveSkill, SkillsMessage.Confirmed({ name: 'tdd' }))
        .expectExact(RemoveSkill.make({ name: 'tdd' }))
        .resolve(RemoveSkill, SkillsMessage.Removed({ name: 'tdd', removed: true }))
        // The removed skill was open: its name leaves the address bar with it.
        .resolve(skillsUrl.writing, undefined)
        .expect(Locator.text('Removed tdd.'))
        .toExist()
        .expect(drawer)
        .toBeAbsent()
        .expectExact(LoadSkills)
        .resolve(LoadSkills, loaded([]))
    }),
  )

  it.effect('scene: a project skill has no Remove in its drawer, and Close puts the drawer away', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      const drawer = Locator.attr('data-skill-drawer', 'repo-map')
      s.resolve(LoadSkills, loaded([skill('repo-map', 'project')]))
        .click(Locator.attr('data-skill-open', 'repo-map'))
        .resolve(skillsUrl.writing, undefined)
        .expectMount(FocusDrawer({}))
        .resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: { ...detail('repo-map'), origin: 'project' } }))
        .expect(Locator.inside(drawer, button('Remove')))
        .toBeAbsent()
        .click(Locator.inside(drawer, button('Close')))
        .expectExact(skillsUrl.save({ skill: '' }))
        .resolve(skillsUrl.writing, undefined)
        .expect(drawer)
        .toBeAbsent()
    }),
  )

  it.effect('story: an importable row imports by copy, replacing a version only when the files differ', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      s.resolve(LoadSkills, loaded([]))
      s.send(SkillsMessage.ClickedFindImportable())
      s.resolve(
        LoadImportable,
        SkillsMessage.LoadedImportable({ importable: [other('s1', 'new'), other('s2', 'installed'), other('s3', 'differs', 'the SKILL.md differs')] }),
      )
      s.send(SkillsMessage.ClickedImport({ source: 'claude', name: 's1', replace: false })).expectExact(
        ImportSkill.make({ source: 'claude', name: 's1', replace: false }),
      )
      s.resolve(ImportSkill, SkillsMessage.Imported({ skills: [skill('s1', 'installed')] }))
      // The list and the importable rows are both read again: the imported skill is installed, so its row is `installed`.
      s.expectExact(LoadSkills, LoadImportable)
      s.resolve(LoadSkills, loaded([skill('s1', 'installed')]))
      s.resolve(LoadImportable, SkillsMessage.LoadedImportable({ importable: [other('s1', 'installed')] }))
      s.send(SkillsMessage.ClickedImport({ source: 'claude', name: 's3', replace: true })).expectExact(
        ImportSkill.make({ source: 'claude', name: 's3', replace: true }),
      )
      s.resolve(ImportSkill, SkillsMessage.Imported({ skills: [skill('s3', 'installed')] }))
      s.expectExact(LoadSkills, LoadImportable)
      s.resolve(LoadSkills, loaded([skill('s1', 'installed'), skill('s3', 'installed')]))
      s.resolve(LoadImportable, SkillsMessage.LoadedImportable({ importable: [other('s3', 'installed')] }))
      assert.deepStrictEqual(
        s.model.skills.map(row => row.name),
        ['s1', 's3'],
      )
    }),
  )

  it.effect('story: cancelling the confirmation keeps the skill', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      s.resolve(LoadSkills, loaded([skill('tdd', 'installed')]))
      s.send(SkillsMessage.ClickedRemove({ name: 'tdd' }))
      s.resolve(AskRemoveSkill, SkillsMessage.Cancelled())
      assert.deepStrictEqual(s.pending, [], 'a no runs nothing')
      assert.deepStrictEqual(
        s.model.skills.map(row => row.name),
        ['tdd'],
      )
    }),
  )
})

describe('Settings › Skills is the skills plugin’s own Settings section', () => {
  it('is listed by the plugin and drawn by its island', () => {
    assert.deepInclude(skillsSettingsSection, { plugin: 'skills', id: 'skills', group: 'harness' })
    assert.deepStrictEqual(skillsSettingsSection.source, { _tag: 'Island', module: '@notrecode/skills/ui/skills' })
    assert.strictEqual(Island.component, Skills)
  })

  // Writing-plugins rule 7: the Settings dialog and a Settings tab are two instances; each keeps its own read.
  it.effect('two instances keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      const second = yield* HtmlScene.make(SkillsNoDeps, {}).pipe(Effect.map(s => s.resolve(skillsUrl.reading, skillsUrl.defaults)))
      first.resolve(LoadSkills, SkillsMessage.Failed({ message: 'boom' }))
      second.resolve(LoadSkills, SkillsMessage.Loaded({ skills: [] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('data-skills-empty', '')).toBeAbsent()
      second.expect(Locator.attr('data-skills-empty', '')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})

describe('Settings › Skills keeps its search and open skill in the URL', () => {
  it.effect('scene: a link opens the section on its search and asks for the skill it names', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SkillsNoDeps, {})
      s.resolve(LoadSkills, loaded([skill('tdd', 'installed'), skill('repo-map', 'project')]))
        .resolve(skillsUrl.reading, { q: 'tdd', skill: 'tdd' })
        .expectExact(LoadDetail.make({ name: 'tdd' }))
        .expectMount(FocusDrawer({}))
        .resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('tdd') }))
        .expect(Locator.attr('data-skill-drawer', 'tdd'))
        .toExist()
    }),
  )
})
