import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { AgentsMd, checkLinks, checkSkills } from '../agents-md.ts'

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
  it('a working plan is archived as a snapshot under plans/work/, dated or not, and nowhere else', () => {
    assert.isTrue(AgentsMd.archivedWorkingPlan('work/notifications.md'))
    assert.isTrue(AgentsMd.archivedWorkingPlan('work/notifications.v2026-11-27.md'))
    assert.isFalse(AgentsMd.archivedWorkingPlan('notifications.v2026-11-27.md'))
    assert.isFalse(AgentsMd.archivedWorkingPlan('work/nested/notifications.v2026-11-27.md'))
    assert.isFalse(AgentsMd.archivedWorkingPlan('work/notifications.v2026-11.md'))
    assert.isFalse(AgentsMd.archivedWorkingPlan('13-cli.md'))
  })

  it.effect('a dated snapshot is indexed once but its machine-local links stay out of the live link check, while a live plan keeps failing', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const write = (file: string, text: string) =>
        Effect.flatMap(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), () => fs.writeFileString(path.join(root, file), text))
      // Both plans carry the same dead reference; only the one that is not an archived snapshot may fail the check.
      const dead = 'See [the reference](~/.references/effect/README.md).\n'
      yield* write('plans/work/README.md', '# Working plans\n\n| Plan |\n| --- |\n| [notifications](notifications.v2026-11-27.md) |\n')
      yield* write('plans/work/notifications.v2026-11-27.md', `# Notifications\n\n${dead}`)
      yield* write('plans/13-cli.md', `# CLI\n\n${dead}`)

      const snapshots: Array<string> = []
      const live: Array<string> = []
      for (const entry of yield* fs.readDirectory(path.join(root, 'plans'), { recursive: true })) {
        if (!entry.endsWith('.md')) continue
        if (AgentsMd.archivedWorkingPlan(entry)) snapshots.push(path.basename(entry))
        else live.push(path.join('plans', entry))
      }
      const indexed = AgentsMd.links(yield* fs.readFileString(path.join(root, 'plans/work/README.md')))
        .map(link => link.path)
        .filter(file => AgentsMd.archivedWorkingPlan(path.join('work', file)))
      assert.deepStrictEqual(snapshots.toSorted(), ['notifications.v2026-11-27.md'], 'a dated snapshot is an archived plan')
      assert.deepStrictEqual(indexed.toSorted(), snapshots.toSorted(), 'the index still names it, and only once')
      assert.deepStrictEqual(live.toSorted(), ['plans/13-cli.md', 'plans/work/README.md'], 'a plan outside work/, and the index itself, stay live')
      const check = yield* checkLinks({ root, files: live })
      assert.deepStrictEqual(
        check.dead.map(entry => entry.file),
        ['plans/13-cli.md'],
        'the live plan is checked; the snapshot is exempt, not the whole repository',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('the skills index is the backticked names opening each list item of the Skills section, prose excluded', () => {
    assert.deepStrictEqual(AgentsMd.skillIndex(sample), ['adopt-from-reference', 'unslop', 'break-ui'])
    assert.deepStrictEqual(AgentsMd.skillIndex('# no skills section\n'), [])
  })

  it('relative links keep their anchor, and skip URLs, images, code blocks and inline code', () => {
    const text = [
      'See [a](plans/a.md#x), [b](https://e.com), [c](#top), [d](mailto:x@y).',
      '[e](<plans/a file.md> "the title"), ![shot](assets/gone.png)',
      '```md',
      '[f](gone.md)',
      '```',
      'A documented example: `[g](gone.md)` and `~~[h](gone.md)~~`.',
      '',
      '1. [i](../i.md)',
    ].join('\n')
    assert.deepStrictEqual(AgentsMd.links(text), [
      { path: 'plans/a.md', anchor: 'x' },
      { path: '', anchor: 'top' },
      { path: 'plans/a file.md', anchor: undefined },
      { path: '../i.md', anchor: undefined },
    ])
    // A `/`-prefixed link is a route of the built site (`/builder/`), not a repository path this walk could resolve.
    assert.deepStrictEqual(AgentsMd.links('[route](/builder/), [site](https://e.com), [in-page](#top)'), [{ path: '', anchor: 'top' }])
  })

  it('a SKILL.md front matter names its own directory, describes when to load it, and stays inside the five keys a harness reads', () => {
    const front = (fields: string) => `---\n${fields}---\n\n# Body\n`
    const kinds = (fields: string) => AgentsMd.skillFrontMatter(front(fields), 'good-name').map(problem => problem.problem)
    assert.deepStrictEqual(kinds('name: good-name\ndescription: Load it when the need shows up.\n'), [])
    assert.deepStrictEqual(kinds('name: other-name\ndescription: Load it when the need shows up.\n'), ['name-mismatch'])
    assert.deepStrictEqual(kinds('name: good-name\n'), ['description-missing'])
    assert.deepStrictEqual(kinds('name: good-name\ndescription: Load it.\nwhen: never\n'), ['unknown-key'])
    assert.deepStrictEqual(kinds(`name: good-name\ndescription: ${'x'.repeat(1025)}\n`), ['description-too-long'])
    assert.deepStrictEqual(
      AgentsMd.skillFrontMatter('# no front matter\n', 'good-name').map(problem => problem.problem),
      ['front-matter-missing'],
    )
    // The three optional keys the repository writes today stay allowed, `metadata:`'s indented block included.
    assert.deepStrictEqual(kinds('name: good-name\ndescription: Load it.\ndisable-model-invocation: true\nlicense: MIT\nmetadata:\n  author: someone\n'), [])
  })

  it('anchors are GitHub heading slugs (spaces become one `-` each, duplicates count up) plus explicit id and name targets', () => {
    const text = [
      '# Plan',
      '## Wave 1 — make it real',
      '### `Schema.d.ts` and [links](x.md)',
      '## Plan',
      '',
      '```md',
      '## not a heading',
      '```',
      '',
      '<a id="custom-anchor"></a>',
    ].join('\n')
    assert.deepStrictEqual(AgentsMd.anchors(text), ['plan', 'wave-1--make-it-real', 'schemadts-and-links', 'plan-1', 'custom-anchor'])
  })

  it.effect('a planted dead link and a missing anchor are found, and the check passes once they are fixed', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const write = (file: string, text: string) =>
        Effect.flatMap(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), () => fs.writeFileString(path.join(root, file), text))
      const files = ['plans/a.md', 'plans/b.md']
      yield* write('plans/b.md', '# Plan B\n\n## Part two\n')
      yield* write('plans/a.md', '# Plan A\n\nSee [b](b.md#part-two), [gone](gone.md), [wrong anchor](b.md#part-three), [top](#plan-a), [self](#nowhere).\n')

      const broken = yield* checkLinks({ root, files })
      assert.deepStrictEqual(broken, {
        files: 2,
        links: 5,
        dead: [
          { file: 'plans/a.md', target: 'gone.md', reason: 'missing-file' },
          { file: 'plans/a.md', target: 'b.md#part-three', reason: 'missing-anchor' },
          { file: 'plans/a.md', target: '#nowhere', reason: 'missing-anchor' },
        ],
      })

      yield* write('plans/a.md', '# Plan A\n\nSee [b](b.md#part-two), [gone](b.md), [top](#plan-a), [self](#plan-a).\n')
      assert.deepStrictEqual(yield* checkLinks({ root, files }), { files: 2, links: 4, dead: [] })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a dead link under docs/ fails, while a site route and a page docs:build generates are skipped, not baselined', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const write = (file: string, text: string) =>
        Effect.flatMap(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), () => fs.writeFileString(path.join(root, file), text))
      const file = 'docs/research/note.md'
      yield* write('.gitignore', 'docs/reference/\n')
      yield* write('docs/research/sibling.md', '# Sibling\n')
      yield* write(file, '# Note\n\nSee [sibling](sibling.md), [gone](gone.md), [builder](/builder/), [config](../reference/config.md).\n')

      const docs = yield* checkLinks({ root, files: [file], ignoredTargets: 'skip' })
      assert.deepStrictEqual(docs, { files: 1, links: 3, dead: [{ file, target: 'gone.md', reason: 'missing-file' }] })
      // The same generated target is still a failure in the plans and skills walk: the option is what spares it.
      const strict = yield* checkLinks({ root, files: [file] })
      assert.deepStrictEqual(
        strict.dead.map(entry => entry.target),
        ['gone.md', '../reference/config.md'],
      )

      yield* write(file, '# Note\n\nSee [sibling](sibling.md), [builder](/builder/), [config](../reference/config.md).\n')
      assert.deepStrictEqual(yield* checkLinks({ root, files: [file], ignoredTargets: 'skip' }), { files: 1, links: 2, dead: [] })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('every SKILL.md names its own directory and carries a description', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const check = yield* checkSkills({ root })
      assert.isAtLeast(check.files.length, 25, 'the check must read every skill, not pass on an empty directory')
      assert.deepStrictEqual(
        check.problems,
        [],
        'A skill whose `name` no longer matches its directory, or whose front matter is missing a description or carries a key no harness reads, is a skill nobody is routed to: fix its front matter.',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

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

  // It reads every live plan and skill: 0.6 s on a quiet machine, 2.1 s measured under load, so the 2 s default is not a budget it can keep.
  it.effect(
    'every relative link in AGENTS.md, PRINCIPLES.md, apps/web/DESIGN.md, live plans, .agents/skills/**/*.md and docs/**/*.md resolves, anchors included',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '../../..')
        // DESIGN.md holds learn-taste's rules, and a vendored skill's sibling LESSONS.md holds the lessons it may not edit:
        // both are read by the skills that route that work, so a dead link in either is as stale as one in AGENTS.md.
        const files = ['AGENTS.md', 'PRINCIPLES.md', 'apps/web/DESIGN.md']
        for (const entry of yield* fs.readDirectory(path.join(root, '.agents/skills'), { recursive: true })) {
          if (entry.endsWith('.md')) files.push(path.join('.agents/skills', entry))
        }
        const index = 'work/README.md'
        const snapshots: Array<string> = []
        for (const entry of yield* fs.readDirectory(path.join(root, 'plans'), { recursive: true })) {
          if (!entry.endsWith('.md')) continue
          // An archived working plan preserves the original prose, machine-local references included.
          if (AgentsMd.archivedWorkingPlan(entry)) snapshots.push(path.basename(entry))
          else files.push(path.join('plans', entry))
        }
        const indexed = AgentsMd.links(yield* fs.readFileString(path.join(root, 'plans', index)))
          .map(link => link.path)
          .filter(file => AgentsMd.archivedWorkingPlan(path.join('work', file)))
        assert.deepStrictEqual(indexed.toSorted(), snapshots.toSorted(), 'Index every archived working plan exactly once.')
        // A walk that found nothing (a renamed directory, a broken filter) must fail rather than pass vacuously.
        assert.isAtLeast(files.length, 60, 'the check must walk AGENTS.md, PRINCIPLES.md, DESIGN.md, every skill and every plan')
        assert.include(files, 'apps/web/DESIGN.md', 'the walk reads DESIGN.md, where learn-taste writes a rule')
        const check = yield* checkLinks({ root, files: [...new Set(files)].toSorted() })
        assert.isAtLeast(check.links, 700, 'the check must read the links, not only the file names')
        assert.deepStrictEqual(
          check.dead,
          [],
          'A plan was renamed or retired, or a linked file was dropped: point the link at the file that now holds the content, or remove the sentence when the target is gone. A link into a gitignored path (verification/results/, node_modules/) is machine-local: cite it as code text instead.',
        )
        // `docs/` is a corpus of its own: it links to the site's routes and to pages `docs:build` generates, so those
        // two are skipped there and its research notes are held to the same rule as a plan.
        const docs = (yield* fs.glob('docs/**/*.md', { root })).toSorted()
        const docsCheck = yield* checkLinks({ root, files: docs, ignoredTargets: 'skip' })
        assert.isAtLeast(docsCheck.files, 300, 'the docs walk must read the research notes, the guides and the start pages')
        assert.isAtLeast(docsCheck.links, 300, 'the docs walk must read the links, not only the file names')
        assert.deepStrictEqual(
          docsCheck.dead,
          [],
          'A research note was renamed or retired, or a linked file was dropped: point the link at the file that now holds the content, or drop the link and keep the sentence as code text when the target is gone.',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    15_000,
  )
})
