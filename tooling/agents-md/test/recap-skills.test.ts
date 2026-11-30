import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * VISION 8.8 and golden rule 9: the recap workflow is documented, and the documentation is the contract. The recap
 * reads as a product changelog first — what a user can now do — and only then the internal changes, the work in
 * flight, what is blocked and the most important missing work, in that order. Both files also keep the rule that a
 * recap never prints a commit ID, a ref or a test name unless the requester asked for them: an unasked-for ref turns a
 * product changelog back into an engineering report, which is the failure VISION 8.8 names.
 */

/** The recap's five sections, in the order VISION 8.8 states them. */
const sections = ['TL;DR', 'Done in window', 'In flight', 'Not finished / blocked', 'Remaining core + most important missing']

const headings = (text: string): ReadonlyArray<string> => Array.from(text.matchAll(/^#{2,6}[ \t]+(.+?)[ \t]*#*$/gm), match => (match[1] ?? '').trim())

/** The one paragraph stating the no-IDs rule: the block that names commit IDs. */
const ruleParagraph = (text: string): string | undefined => text.split(/\n[ \t]*\n/).find(paragraph => /commit IDs?/i.test(paragraph))

describe('the recap skills', () => {
  it.effect('work-recap keeps its five sections, in the order VISION 8.8 states them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const text = yield* fs.readFileString(path.join(root, '.agents/skills/work-recap/SKILL.md'))
      const found = headings(text)
      const positions = sections.map(section => found.indexOf(section))
      assert.deepStrictEqual(
        positions.filter(position => position < 0),
        [],
        `every section is a heading of its own: ${sections.join(' / ')}; found ${found.join(' / ')}`,
      )
      assert.deepStrictEqual(
        positions,
        positions.toSorted((left, right) => left - right),
        'the sections stay in VISION 8.8 order: the product view first, the missing work last',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('both recap skills forbid commit IDs, refs and test names unless the requester asked', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      for (const file of ['.agents/skills/work-recap/SKILL.md', '.agents/skills/changelog/SKILL.md']) {
        const text = yield* fs.readFileString(path.join(root, file))
        const paragraph = ruleParagraph(text)
        assert.isDefined(paragraph, `${file} keeps one paragraph stating the no-IDs rule`)
        const rule = paragraph ?? ''
        for (const forbidden of ['commit ids', 'refs', 'test names']) {
          assert.include(rule.toLowerCase(), forbidden, `${file} names ${forbidden} among what it never prints`)
        }
        assert.match(rule, /\b(asks?|asked|request(?:er|s)?)\b/i, `${file} makes the exception an explicit request`)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
