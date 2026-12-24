import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Config, Effect, FileSystem, Option, Path } from 'effect'
import { writeFixtureHome } from '../../../plugins/sessions/test/fixtures.ts'
import { scratch } from '@notrecode/cli-testing/scratch'
import { notre } from './parity.ts'
import { writeRecording } from '@notrecode/cli-testing/scrub'

/**
 * Parity of the commands whose hand-written renderer moved into an exposure `render` spec (P-9). Each baseline under
 * `artifacts/render-parity/` was recorded from the hand-written command before it was deleted
 * (`NOTRECODE_RENDER_BASELINE=1`); the generated command that replaced it must print the same text, stdout and stderr in
 * order. Homes, projects, timestamps and thread ids are placeholders. The later waves are in `render-parity-runs.test.ts`
 * and `render-parity-triggers.test.ts`.
 */
const cases: ReadonlyArray<{ readonly name: string; readonly args: ReadonlyArray<string> }> = [
  { name: 'models-list', args: ['models', 'list'] },
  { name: 'models-list-provider', args: ['models', 'list', '--provider', 'nobody'] },
  { name: 'agents-list', args: ['agents', 'list'] },
  { name: 'runs-kinds', args: ['runs', 'kinds'] },
  { name: 'skills-list', args: ['skills', 'list'] },
  { name: 'skills-list-query', args: ['skills', 'list', 'parity'] },
  { name: 'memory-search', args: ['memory', 'search', 'parity'] },
  { name: 'memory-search-none', args: ['memory', 'search', 'zzzunmatched'] },
  { name: 'workspaces-list', args: ['workspaces', 'list'] },
  { name: 'sessions-sources', args: ['sessions', 'sources'] },
  { name: 'sessions-index', args: ['sessions', 'index'] },
  { name: 'sessions-search', args: ['sessions', 'search', 'login cookie'] },
  { name: 'sessions-search-none', args: ['sessions', 'search', 'zzzunmatched'] },
  { name: 'sessions-show', args: ['sessions', 'show', 'claude:claude-1', '--limit', '2'] },
  { name: 'sessions-import', args: ['sessions', 'import', 'codex:codex-1'] },
]

const skill = `---
name: parity-skill
description: A skill the render parity test lists.
---

Say hello.
`

describe('generated commands render like the hand-written ones they replaced', () => {
  it.live(
    'every migrated command prints its recorded baseline',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* writeFixtureHome(dirs.home)
        yield* fs.makeDirectory(path.join(dirs.project, '.agents', 'skills', 'parity-skill'), { recursive: true })
        yield* fs.writeFileString(path.join(dirs.project, '.agents', 'skills', 'parity-skill', 'SKILL.md'), skill)
        const eachNotre = (args: ReadonlyArray<string>) => notre(dirs, args)
        const noted = yield* eachNotre(['memory', 'note', 'parity note for the render test', '--tags', 'render,parity'])
        assert.isTrue(noted.success, noted.output)
        for (const source of ['claude', 'codex', 'opencode', 'pi']) assert.isTrue((yield* eachNotre(['sessions', 'enable', source])).success)

        const capture = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_RENDER_BASELINE')))
        const directory = path.resolve(import.meta.dirname, '..', 'artifacts', 'render-parity')
        yield* fs.makeDirectory(directory, { recursive: true })
        const mismatches: Array<string> = []
        for (const each of cases) {
          const result = yield* eachNotre(each.args)
          const threadId = /as thread (\S+):/u.exec(result.stdout)?.[1]
          const text = [
            `$ notre ${each.args.map(arg => (/\s/u.test(arg) ? `'${arg}'` : arg)).join(' ')}`,
            result.output
              .replaceAll(dirs.home, '<home>')
              .replaceAll(dirs.project, '<project>')
              .replaceAll(threadId ?? '\u0000', '<thread>')
              .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu, '<time>')
              .replace(/n:[0-9a-z-]{6,}/gu, 'n:<note>')
              .replace(/^\d\.\d{3}\t/gmu, '<score>\t'),
            result.failure === undefined ? '' : `[exit ${result.exitCode}] ${result.failure.message}\n`,
          ].join('\n')
          const file = path.join(directory, `${each.name}.txt`)
          if (capture === '1') {
            yield* writeRecording({ file, text })
            continue
          }
          const baseline = yield* fs.readFileString(file)
          if (baseline !== text) mismatches.push(`${each.name}\n--- baseline\n${baseline}\n--- now\n${text}`)
        }
        assert.deepStrictEqual(mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About twenty in-process boots of the full CLI profile, each opening the fixture home's SQLite file.
    60_000,
  )
})
