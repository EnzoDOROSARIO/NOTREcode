import { assert, describe, it } from '@effect/vitest'
import { SkillDetail, SkillSummary, skillsGet, skillsList } from '@maocode/skills/contracts'
import { Effect, Exit, Option, Schema } from 'effect'
import scenes from '../../../plugins/skills/ui/scenes.ts'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'

/**
 * The Skills section from its scenes (`plugins/skills/ui/scenes.ts`, plans/sandbox.md chunk A): the rows the island draws,
 * decoded through `skills.list` and `skills.get`'s own Schemas by the scene's fake kernel — the same fixtures the browser
 * showcase and the screenshot runner draw.
 *
 * The row that matters most is the origin pill: an installed skill can be removed here, a project skill is a file in the
 * project and its row offers no Remove. This test proves a scene holds both kinds, that one row's instructions are
 * readable through the same call its Show button makes, and that a scene answers only the reads it declares.
 */

/** The scenes the reads use, as the declaration holds them. */
const fixtureScene = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return found
}

const kernelFor = (id: string) => Effect.runSync(SceneKernel.make({ scene: id, fixtures: fixtureScene(id).fixtures }))

const listInput: typeof skillsList.input.Type = {}
const getInput: typeof skillsGet.input.Type = { name: 'conventional-commits' }

/** The failure a faked call ended with, whatever kind of failure it is: the kernel resolves it, the scene refuses it. */
const failureOf = <A, E>(effect: Effect.Effect<A, E>): E => Option.getOrThrow(Exit.findErrorOption(Effect.runSync(Effect.exit(effect))))

/** The rows a scene shows, decoded through the operation's own Schema: a drifted fixture fails here, not in a capture. */
const rowsOf = (scene: string): ReadonlyArray<SkillSummary> =>
  Schema.decodeUnknownSync(Schema.Array(SkillSummary))(Effect.runSync(kernelFor(scene).client.invoke(skillsList, listInput)))

const detailOf = (scene: string): SkillDetail => Schema.decodeUnknownSync(SkillDetail)(Effect.runSync(kernelFor(scene).client.invoke(skillsGet, getInput)))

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
    // The panel offers Remove only where `skills.remove` could delete the folder: the project row has none.
    assert.deepStrictEqual(
      rows.map(row => (row.origin === 'installed' ? 'Remove offered' : 'no Remove')),
      ['Remove offered', 'no Remove', 'Remove offered'],
    )
  })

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

  it('the error scene fails skills.list with the message the section shows, as the kernel’s own failure', () => {
    const kernel = kernelFor('skills-error')
    assert.include(failureOf(kernel.client.invoke(skillsList, listInput)).message, 'database is locked')
    assert.deepStrictEqual(kernel.refusedCalls(), [])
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
