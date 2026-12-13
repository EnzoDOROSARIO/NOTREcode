import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { skillsImportable } from '../src/contracts.ts'
import { skillsPlugin } from '../src/plugin.ts'

/**
 * One entry under a harness' skills folder that cannot be read (a `chmod 000` folder, a dangling symlink) must not hide
 * every other skill: the scan lists what it can read and keeps one note naming the folder it skipped.
 */

const skillMd = (description: string) => `---\nname: ignored\ndescription: ${description}\n---\n\nInstructions.\n`

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-skills-unreadable-' })
  const harness = path.join(root, 'harness')
  const installed = path.join(root, 'skills')
  const write = (relative: string, text: string) =>
    Effect.gen(function* () {
      const target = path.join(harness, relative)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFileString(target, text)
    })

  yield* write('.claude/skills/release/SKILL.md', skillMd('Cut a release with a changelog.'))
  yield* write('.claude/skills/locked/SKILL.md', skillMd('Behind a folder no one can read.'))
  yield* write('.codex/skills/checklist/SKILL.md', skillMd('Keep a checklist per change.'))
  // The lock is restored before the temp folder is removed, so the cleanup can descend into it.
  const locked = path.join(harness, '.claude', 'skills', 'locked')
  yield* Effect.addFinalizer(() => fs.chmod(locked, 0o755).pipe(Effect.ignore))
  yield* fs.chmod(locked, 0o000)
  yield* fs.makeDirectory(installed, { recursive: true })

  return { harness, installed }
})

const kernelOn = (dirs: { readonly harness: string; readonly installed: string }) =>
  makeKernel([skillsPlugin({ installed: dirs.installed, harnessHome: dirs.harness, expose: false })])

describe('skills importable with an unreadable entry', () => {
  it.live(
    'lists the readable skills and one note naming the folder it could not read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const kernel = yield* kernelOn(dirs)
        const listed = yield* kernel.invoke(skillsImportable, {})
        assert.deepStrictEqual(listed.map(skill => `${skill.source}/${skill.name}:${skill.status}`).sort(), [
          'claude/locked:invalid',
          'claude/release:new',
          'codex/checklist:new',
        ])
        const skipped = listed.find(skill => skill.name === 'locked')
        assert.include(skipped?.reason ?? '', 'could not be read', 'the note says why the folder is missing from the list')
        assert.include(skipped?.path ?? '', 'locked', 'the note names the folder to fix')
        assert.deepInclude(skipped, { files: [], description: '' })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )
})
