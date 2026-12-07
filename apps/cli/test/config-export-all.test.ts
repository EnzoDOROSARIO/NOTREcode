import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { ConfigExport } from '@maocode/config/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

const skillMd = '---\nname: checklist\ndescription: Keep a checklist per change.\n---\n\nTick every box.\n'

it.live(
  'mao config export --all: one document with every section, its size and what was left out; it imports section by section',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* scratch
      const target = yield* scratch
      yield* fs.makeDirectory(path.join(source.home, 'skills', 'checklist'), { recursive: true })
      yield* fs.writeFileString(path.join(source.home, 'skills', 'checklist', 'SKILL.md'), skillMd)
      const file = path.join(source.root, 'setup.json')

      const exported = yield* runCliIn({ home: source.home, project: source.project, args: ['config', 'export', '--all', '--out', file] })
      assert.isTrue(exported.success, exported.output)
      const document = Schema.decodeUnknownSync(Schema.fromJsonString(ConfigExport))(yield* fs.readFileString(file))
      assert.deepStrictEqual(Object.keys(document.sections ?? {}).toSorted(), ['layouts', 'packs', 'skills'])
      assert.deepStrictEqual(
        document.sections?.skills?.skills.map(skill => skill.name),
        ['checklist'],
      )
      assert.match(exported.stderr, /wrote .*setup\.json: 0 settings, 0 layouts, 0 packs, 1 skill \(\d+ bytes\)/)
      assert.include(exported.stderr, 'left out themes:')

      const preview = yield* runCliIn({ home: target.home, project: target.project, args: ['config', 'import', file] })
      assert.isTrue(preview.success, preview.output)
      assert.include(preview.stdout, 'set    skills: checklist')
      const applied = yield* runCliIn({ home: target.home, project: target.project, args: ['config', 'import', file, '--apply', '--yes'] })
      assert.isTrue(applied.success, applied.output)
      assert.strictEqual(yield* fs.readFileString(path.join(target.home, 'skills', 'checklist', 'SKILL.md')), skillMd)

      yield* recordOutput({
        name: 'config-export-all',
        command: 'mao config export --all --out <tmp>/setup.json && mao config import <tmp>/setup.json',
        text: `${exported.output}${preview.output}`,
        replace: [[source.root, '<tmp>']],
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60000,
)
