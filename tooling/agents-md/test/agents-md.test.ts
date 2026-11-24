import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { AgentsMd } from '../agents-md.ts'

const sample = `# x

## Skills

Load the matching skill before the work it covers:

1. \`adopt-from-reference\` — borrowing.
2. \`unslop\`, \`break-ui\` — web UI.

Shared skills (\`focused-validation\`) live in ~/.agents/skills.

## Next

1. \`not-a-skill\` — another section.
`

describe('AGENTS.md checks', () => {
  it('the skills index is the backticked names opening each list item of the Skills section, prose excluded', () => {
    assert.deepStrictEqual(AgentsMd.skillIndex(sample), ['adopt-from-reference', 'unslop', 'break-ui'])
    assert.deepStrictEqual(AgentsMd.skillIndex('# no skills section\n'), [])
  })

  it('relative links drop anchors and skip URLs, in-page anchors and code fences', () => {
    const text = 'See [a](plans/a.md#x), [b](https://e.com), [c](#top), [d](mailto:x@y).\n```md\n[e](gone.md)\n```\n[f](../f.md)'
    assert.deepStrictEqual(AgentsMd.relativeLinks(text), ['plans/a.md', '../f.md'])
  })

  it.effect('AGENTS.md lists exactly the skills in .agents/skills/', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const listed = AgentsMd.skillIndex(yield* fs.readFileString(path.join(root, 'AGENTS.md'))).toSorted()
      const entries = yield* fs.readDirectory(path.join(root, '.agents/skills'))
      const present: Array<string> = []
      for (const entry of entries) if (yield* fs.exists(path.join(root, '.agents/skills', entry, 'SKILL.md'))) present.push(entry)
      assert.deepStrictEqual(
        listed,
        present.toSorted(),
        'Add each new .agents/skills/<name> to the AGENTS.md Skills section with when to load it; drop removed ones.',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('every relative link in AGENTS.md and PRINCIPLES.md resolves', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const broken: Array<string> = []
      for (const file of ['AGENTS.md', 'PRINCIPLES.md']) {
        for (const target of AgentsMd.relativeLinks(yield* fs.readFileString(path.join(root, file)))) {
          if (!(yield* fs.exists(path.resolve(root, target)))) broken.push(`${file} → ${target}`)
        }
      }
      assert.deepStrictEqual(broken, [], 'A plan was renamed or retired: point the link at its new home (complete-plan moves content into docs).')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('every relative link in each .agents/skills SKILL.md and its references resolves', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const skills = path.join(root, '.agents/skills')
      const files: Array<string> = []
      for (const skill of yield* fs.readDirectory(skills)) {
        if (yield* fs.exists(path.join(skills, skill, 'SKILL.md'))) files.push(path.join(skill, 'SKILL.md'))
        const references = path.join(skills, skill, 'references')
        if (!(yield* fs.exists(references))) continue
        for (const entry of yield* fs.readDirectory(references, { recursive: true }))
          if (entry.endsWith('.md')) files.push(path.join(skill, 'references', entry))
      }
      const broken: Array<string> = []
      for (const file of files) {
        const absolute = path.join(skills, file)
        for (const target of AgentsMd.relativeLinks(yield* fs.readFileString(absolute))) {
          if (!(yield* fs.exists(path.resolve(path.dirname(absolute), target)))) broken.push(`${file} → ${target}`)
        }
      }
      assert.deepStrictEqual(broken, [], 'Copy the linked file into the skill, or drop the link when the file was left out on purpose.')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
