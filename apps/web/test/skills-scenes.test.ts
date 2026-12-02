// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { SkillDetail, SkillSummary, skillsGet, skillsList } from '@maocode/skills/contracts'
import { Effect, Exit, Layer, Option, Schema } from 'effect'
import scenes from '../../../plugins/skills/ui/scenes.ts'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import {
  AskRemoveSkill,
  ImportSkill,
  LoadDetail,
  LoadImportable,
  LoadSkills,
  RemoveSkill,
  SkillsMessage,
  SkillsNoDeps,
} from '../src/web/views/islands/skills-component.ts'

/**
 * The Skills section from its scenes (`plugins/skills/ui/scenes.ts`, plans/sandbox.md chunk A): the rows the island draws,
 * decoded through `skills.list` and `skills.get`'s own Schemas by the scene's fake kernel, and mounted — the real section,
 * given the scene's answer, as `apps/web/sandbox/mount.ts` draws it for the browser showcase and the screenshot runner.
 *
 * The row that matters most is the origin pill: an installed skill can be removed here, a project skill is a file in the
 * project and its row offers no Remove. Reading that off the fixture proves the data, never the section — Remove is a
 * button, so this test mounts the scene and asserts the buttons the section draws. It also proves one row's instructions
 * are readable through the same call its Show button makes, and that a scene answers only the reads it declares.
 */

/** The scenes the reads use, as the declaration holds them. */
const fixtureScene = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return found
}

const kernelFor = (id: string) => Effect.runSync(SceneKernel.make({ scene: id, fixtures: fixtureScene(id).fixtures }))

/** The section as the viewer mounts it: the real island, reading the scene's fake kernel as the page's connection. */
const skillsOn = (kernel: SceneKernel) =>
  SkillsNoDeps.pipe(
    Component.provide([
      LoadSkills.layer,
      LoadDetail.layer,
      LoadImportable.layer,
      ImportSkill.layer,
      RemoveSkill.layer,
      Layer.succeed(KernelClient, KernelClient.of(kernel.client)),
    ]),
  )

const inRow = (name: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-skill', name), locator)

const listInput: typeof skillsList.input.Type = {}
const getInput: typeof skillsGet.input.Type = { name: 'conventional-commits' }

/** The failure a faked call ended with, whatever kind of failure it is: the kernel resolves it, the scene refuses it. */
const failureOf = <A, E>(effect: Effect.Effect<A, E>): E => Option.getOrThrow(Exit.findErrorOption(Effect.runSync(Effect.exit(effect))))

/** The rows a scene shows, decoded through the operation's own Schema: a drifted fixture fails here, not in a capture. */
const rowsOf = (scene: string): ReadonlyArray<SkillSummary> =>
  Schema.decodeUnknownSync(Schema.Array(SkillSummary))(Effect.runSync(kernelFor(scene).client.invoke(skillsList, listInput)))

const detailOf = (scene: string): SkillDetail => Schema.decodeUnknownSync(SkillDetail)(Effect.runSync(kernelFor(scene).client.invoke(skillsGet, getInput)))

/** `skills.list`'s answer to the message the section draws it from, as its own `LoadSkills` layer does. */
const loaded = (scene: string) => SkillsMessage.Loaded({ skills: [...rowsOf(scene)] })

/** `skills.get`'s answer to the message one row's Show draws, as its own `LoadDetail` layer does. */
const loadedDetail = (scene: string) => SkillsMessage.LoadedDetail({ detail: detailOf(scene) })

describe('the Skills section from its scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(each => `${each.id} ${each.state} ${each.viewport}`),
      [
        'skills-empty empty desktop',
        'skills-loading loading desktop',
        'skills-error error desktop',
        'skills-populated populated desktop',
        'skills-phone phone phone',
      ],
    )
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/skills/ui/scenes.ts', scenes }]), [
      'skills-empty',
      'skills-error',
      'skills-loading',
      'skills-phone',
      'skills-populated',
    ])
  })

  it('the populated scene is an installed skill, a project skill and an installed one from a pack', () => {
    const rows = rowsOf('skills-populated')
    assert.deepStrictEqual(
      rows.map(row => `${row.name} ${row.origin} ${row.pack ?? 'no pack'}`),
      ['conventional-commits installed no pack', 'release-notes project no pack', 'unslop installed ui-pack'],
    )
    assert.deepStrictEqual(
      rows.map(row => `${row.files.length} file(s) ${row.path}`),
      ['2 file(s) ~/.maocode/skills/conventional-commits', '1 file(s) /home/emi/dev/maocode/skills/release-notes', '3 file(s) ~/.maocode/skills/unslop'],
    )
  })

  it.effect('the populated scene mounts the section, and Remove is a button on the installed rows alone', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(skillsOn(kernelFor('skills-populated')), {})
      s.resolve(LoadSkills, loaded('skills-populated'))
        .expect(Locator.attr('data-skill'))
        .toHaveCount(3)
        .expect(inRow('conventional-commits', Locator.attr('data-origin', 'installed')))
        .toHaveText('installed')
        .expect(inRow('release-notes', Locator.attr('data-origin', 'project')))
        .toHaveText('project')
        // Two installed rows offer Remove: the folder under the installation's skills is what `skills.remove` deletes.
        .expect(Locator.attr('data-skill-action', 'remove'))
        .toHaveCount(2)
        .expect(inRow('conventional-commits', Locator.attr('data-skill-action', 'remove')))
        .toHaveText('Remove')
        .expect(inRow('unslop', Locator.attr('data-skill-action', 'remove')))
        .toHaveText('Remove')
        // The project skill is a file in the project, so its row offers Show alone.
        .expect(inRow('release-notes', Locator.attr('data-skill-action', 'remove')))
        .toBeAbsent()
        .expect(inRow('release-notes', Locator.attr('data-skill-action', 'show')))
        .toHaveText('Show')
    }),
  )

  it.effect('one row’s Show is the same read, mounted: its instructions reach the section, and Remove asks first', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(skillsOn(kernelFor('skills-populated')), {})
      s.resolve(LoadSkills, loaded('skills-populated'))
        .click(inRow('conventional-commits', Locator.attr('data-skill-action', 'show')))
        .expectExact(LoadDetail.make(getInput))
        .resolve(LoadDetail, loadedDetail('skills-populated'))
        .expect(Locator.attr('data-skill-detail', 'conventional-commits'))
        .toExist()
        .expect(Locator.text('Conventional Commit titles', { exact: false }))
        .toExist()
        // Remove deletes a folder, so the row's button asks the page dialog before it does, naming the skill.
        .click(inRow('unslop', Locator.attr('data-skill-action', 'remove')))
        .expectHas(AskRemoveSkill.make({ name: 'unslop' }))
        .resolve(AskRemoveSkill, SkillsMessage.Cancelled())
    }),
  )

  it.effect('the empty scene mounts the section as its one empty line, with no row to remove', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(skillsOn(kernelFor('skills-empty')), {})
      s.resolve(LoadSkills, loaded('skills-empty'))
        .expect(Locator.attr('data-skills-empty'))
        .toHaveText('No skill installed or in the project.')
        .expect(Locator.attr('data-skill'))
        .toHaveCount(0)
        .expect(Locator.attr('data-skill-action', 'remove'))
        .toHaveCount(0)
    }),
  )

  it('the error scene fails skills.list with the message the section shows, as the kernel’s own failure', () => {
    const kernel = kernelFor('skills-error')
    assert.include(failureOf(kernel.client.invoke(skillsList, listInput)).message, 'database is locked')
    assert.deepStrictEqual(kernel.refusedCalls(), [])
  })

  it.effect('the error scene mounts the failure as an alert, and no empty state claims there is no skill', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(skillsOn(kernelFor('skills-error')), {})
      const failure = failureOf(kernelFor('skills-error').client.invoke(skillsList, listInput))
      s.resolve(LoadSkills, SkillsMessage.Failed({ message: SceneKernel.textOf(failure) }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText(/SkillsStorageFailure: database is locked/u)
        .expect(Locator.attr('data-skills-empty'))
        .toBeAbsent()
    }),
  )

  it('one row’s Show is the same read, and its instructions are the SKILL.md body', () => {
    const detail = detailOf('skills-populated')
    assert.strictEqual(detail.name, 'conventional-commits')
    assert.deepStrictEqual(detail.files, ['SKILL.md', 'references/examples.md'])
    assert.include(detail.instructions, 'Conventional Commit titles')
    assert.isNull(detail.contents)
  })

  it('the empty scene answers no row, which is the section’s one empty line', () => {
    assert.deepStrictEqual(rowsOf('skills-empty'), [])
  })

  it('the loading scene answers nothing, and a scene answers only the reads it declares', () => {
    const loading = kernelFor('skills-loading')
    assert.include(failureOf(loading.client.invoke(skillsList, listInput)).message, 'skills.list has no answer in scene skills-loading')
    assert.deepStrictEqual(
      loading.refusedCalls().map(refusal => refusal.operation),
      ['skills.list'],
    )
    const kernel = kernelFor('skills-populated')
    assert.include(
      failureOf(kernel.client.invokeById('skills.remove', { name: 'unslop', confirm: true })).message,
      'skills.remove has no answer in scene skills-populated',
    )
    // Reading a row's list and its instructions is what the scene declares; nothing else is left refused by them.
    assert.deepStrictEqual(rowsOf('skills-populated').length, 3)
    assert.strictEqual(detailOf('skills-populated').name, 'conventional-commits')
  })
})
