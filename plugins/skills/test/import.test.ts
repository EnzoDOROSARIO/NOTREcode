import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { maxSkillFileBytes, skillsGet, skillsImport, skillsImportable, skillsRemove } from '../src/contracts.ts'
import { skillsPlugin } from '../src/plugin.ts'

/**
 * Importing skills from Claude Code, Codex, opencode, pi and the shared `~/.agents`. Every test runs on a fake harness
 * home under a temp directory: the user's real `~/.claude`, `~/.codex`, `~/.config/opencode`, `~/.pi` and `~/.agents`
 * are never read.
 */

const skillMd = (description: string, body = 'Instructions.') => `---\nname: ignored\ndescription: ${description}\n---\n\n${body}\n`

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-skills-import-' })
  const harness = path.join(root, 'harness')
  const installed = path.join(root, 'skills')
  const write = (relative: string, text: string) =>
    Effect.gen(function* () {
      const target = path.join(harness, relative)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFileString(target, text)
    })
  yield* fs.makeDirectory(installed, { recursive: true })

  // Claude Code: `skills/<name>/`, `skills/synced/<uuid>/<name>/`, and a `.trash` folder that is not a skill.
  yield* write('.claude/skills/release/SKILL.md', skillMd('Cut a release with a changelog.', '# Release\n\nRun scripts/tag.sh.'))
  yield* write('.claude/skills/release/scripts/tag.sh', 'echo tag\n')
  yield* write('.claude/skills/review/SKILL.md', skillMd('Review a diff before it lands.'))
  yield* write('.claude/skills/synced/4f2c9a/review-synced/SKILL.md', skillMd('Review one synced from a teammate.'))
  yield* write('.claude/skills/.trash/deleted/SKILL.md', skillMd('Removed long ago.'))
  yield* write('.claude/skills/Uppercase/SKILL.md', skillMd('A folder name no skill can have.'))

  // Codex, opencode and pi each keep skills under their own home.
  yield* write('.codex/skills/checklist/SKILL.md', skillMd('Keep a checklist per change.'))
  yield* write('.config/opencode/skills/tidy/SKILL.md', skillMd('Tidy the repo before a review.'))
  yield* write('.pi/agent/skills/deploy/SKILL.md', skillMd('Deploy the app.', '# Deploy\n\nShip it.'))
  yield* write('.pi/agent/skills/huge/SKILL.md', skillMd('Too big to copy.'))
  yield* write('.pi/agent/skills/huge/reference.md', 'x'.repeat(maxSkillFileBytes + 1))
  // The shared agent folder other harnesses symlink their skills from: Nix owns it, so it is linked, never copied.
  yield* write('.agents/skills/antislop/SKILL.md', skillMd('Remove slop from prose.'))

  // An installed skill whose files differ from the codex one: importing it needs `replace: true`.
  yield* fs.makeDirectory(path.join(installed, 'checklist'), { recursive: true })
  yield* fs.writeFileString(path.join(installed, 'checklist', 'SKILL.md'), skillMd('An older checklist.'))

  return { harness, installed }
})

const kernelOn = (dirs: { readonly harness: string; readonly installed: string }, platform = 'linux') =>
  makeKernel([skillsPlugin({ installed: dirs.installed, harnessHome: dirs.harness, platform })])

/** The single summary an import returns, without reading a possibly missing index. */
const one = <A>(values: ReadonlyArray<A>, what: string) => {
  assert.strictEqual(values.length, 1, `one ${what}`)
  const [value] = values
  if (value === undefined) throw new Error(`no ${what} was imported`)
  return value
}

describe('skills import', () => {
  it.live(
    'reads OpenCode skills from ~/.config/opencode on every OS, never the platform config directory',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-skills-platforms-' })
        const harness = path.join(root, 'harness')
        const installed = path.join(root, 'skills')
        yield* fs.makeDirectory(installed, { recursive: true })
        // Where OpenCode keeps skills on every OS, and the platform folder it never reads.
        yield* fs.makeDirectory(path.join(harness, '.config', 'opencode', 'skills', 'xdg-tidy'), { recursive: true })
        yield* fs.writeFileString(path.join(harness, '.config', 'opencode', 'skills', 'xdg-tidy', 'SKILL.md'), skillMd('Tidy any checkout.'))
        yield* fs.makeDirectory(path.join(harness, 'Library', 'Application Support', 'opencode', 'skills', 'mac-tidy'), { recursive: true })
        yield* fs.writeFileString(
          path.join(harness, 'Library', 'Application Support', 'opencode', 'skills', 'mac-tidy', 'SKILL.md'),
          skillMd('Tidy a Mac checkout.'),
        )

        for (const platform of ['linux', 'darwin', 'win32']) {
          const listed = yield* (yield* kernelOn({ harness, installed }, platform)).invoke(skillsImportable, { source: 'opencode' })
          assert.deepStrictEqual(
            listed.map(skill => skill.name),
            ['xdg-tidy'],
            platform,
          )
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )

  it.live(
    'lists the skills every other harness keeps, with the status an import would have',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const kernel = yield* kernelOn(dirs)
        const listed = yield* kernel.invoke(skillsImportable, {})
        assert.deepStrictEqual(listed.map(skill => `${skill.source}/${skill.name}:${skill.status}`).sort(), [
          'agents/antislop:new',
          'claude/Uppercase:invalid',
          'claude/release:new',
          'claude/review-synced:new',
          'claude/review:new',
          'codex/checklist:differs',
          'opencode/tidy:new',
          'pi/deploy:new',
          'pi/huge:invalid',
        ])
        // Dot folders and `*.hm-backup` are not skills, and a folder is one only with a SKILL.md.
        assert.isFalse(
          listed.some(skill => skill.name === 'deleted'),
          '.trash is skipped',
        )
        assert.deepInclude(
          listed.find(skill => skill.name === 'release'),
          { files: ['SKILL.md', 'scripts/tag.sh'], description: 'Cut a release with a changelog.' },
        )
        assert.include(listed.find(skill => skill.name === 'review-synced')?.path ?? '', 'synced/4f2c9a')
        assert.include(listed.find(skill => skill.name === 'review-synced')?.path ?? '', 'review-synced')
        // A copy cannot carry a folder name that is not a skill name, or a file past the size a skill holds.
        assert.include(listed.find(skill => skill.name === 'Uppercase')?.reason ?? '', 'skill name')
        assert.include(listed.find(skill => skill.name === 'huge')?.reason ?? '', 'link')
        // `source` narrows the listing.
        assert.deepStrictEqual(
          (yield* kernel.invoke(skillsImportable, { source: 'pi' })).map(skill => skill.name),
          ['deploy', 'huge'],
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )

  it.live(
    'copies a skill into <home>/skills with its source as the pack, then reports it installed',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const kernel = yield* kernelOn(dirs)
        const release = one(yield* kernel.invoke(skillsImport, { source: 'claude', names: ['release'], mode: 'copy' }), 'copied skill')
        assert.deepInclude(release, {
          name: 'release',
          origin: 'installed',
          pack: 'import:claude',
          files: ['SKILL.md', 'scripts/tag.sh'],
        })
        const copied = yield* kernel.invoke(skillsGet, { name: 'release', files: true })
        assert.strictEqual(copied.instructions, '# Release\n\nRun scripts/tag.sh.')
        assert.strictEqual(copied.contents?.['scripts/tag.sh'], 'echo tag\n')
        // The same files are installed now; a different version needs `replace: true`.
        const after = yield* kernel.invoke(skillsImportable, { source: 'claude' })
        assert.strictEqual(after.find(skill => skill.name === 'release')?.status, 'installed')
        const conflict = yield* Effect.flip(kernel.invoke(skillsImport, { source: 'codex', names: ['checklist'], mode: 'copy' }))
        assert.strictEqual(conflict._tag, 'SkillConflict')
        const replaced = one(yield* kernel.invoke(skillsImport, { source: 'codex', names: ['checklist'], mode: 'copy', replace: true }), 'replaced skill')
        assert.deepInclude(replaced, { pack: 'import:codex' })
        assert.strictEqual((yield* kernel.invoke(skillsGet, { name: 'checklist' })).instructions, 'Instructions.')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )

  it.live(
    'refuses to copy a skill it cannot carry but links it, reading the source through the link',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const kernel = yield* kernelOn(dirs)
        const refused = yield* Effect.flip(kernel.invoke(skillsImport, { source: 'pi', names: ['huge'], mode: 'copy' }))
        assert.strictEqual(refused._tag, 'SkillConflict')
        assert.include(refused.hint, 'mode link')
        const source = path.join(dirs.harness, '.pi', 'agent', 'skills', 'deploy')
        const linked = one(yield* kernel.invoke(skillsImport, { source: 'pi', names: ['deploy'], mode: 'link' }), 'linked skill')
        assert.strictEqual(linked.pack, `link:${source}`)
        assert.strictEqual(yield* fs.readLink(path.join(dirs.installed, 'deploy')), source)
        assert.strictEqual((yield* kernel.invoke(skillsGet, { name: 'deploy' })).instructions, '# Deploy\n\nShip it.')
        // An edit in the other harness shows here: the link is the same folder.
        yield* fs.writeFileString(path.join(source, 'SKILL.md'), skillMd('Deploy the app now.', '# Deploy\n\nShip it twice.'))
        const edited = yield* kernel.invoke(skillsGet, { name: 'deploy' })
        assert.strictEqual(edited.description, 'Deploy the app now.')
        assert.strictEqual(edited.instructions, '# Deploy\n\nShip it twice.')
        const huge = one(yield* kernel.invoke(skillsImport, { source: 'pi', names: ['huge'], mode: 'link' }), 'linked skill')
        assert.strictEqual(huge.pack, `link:${path.join(dirs.harness, '.pi', 'agent', 'skills', 'huge')}`)
        // Removing an installed link deletes the link only: the other harness's skill survives.
        yield* kernel.invoke(skillsRemove, { name: 'deploy', confirm: true })
        assert.isFalse(yield* fs.exists(path.join(dirs.installed, 'deploy')))
        assert.isTrue(yield* fs.exists(path.join(source, 'SKILL.md')))
        assert.include(yield* fs.readFileString(path.join(source, 'SKILL.md')), 'Ship it twice.')
        assert.isTrue(yield* fs.exists(path.join(dirs.harness, '.pi', 'agent', 'skills', 'huge', 'SKILL.md')))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )

  it.live(
    'lists and links the shared ~/.agents skills, never copying them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const kernel = yield* kernelOn(dirs)
        const source = path.join(dirs.harness, '.agents', 'skills', 'antislop')
        const listed = yield* kernel.invoke(skillsImportable, { source: 'agents' })
        assert.deepStrictEqual(listed, [
          {
            source: 'agents',
            name: 'antislop',
            description: 'Remove slop from prose.',
            path: source,
            files: ['SKILL.md'],
            status: 'new',
            reason: null,
          },
        ])
        const linked = one(yield* kernel.invoke(skillsImport, { source: 'agents', names: ['antislop'], mode: 'link' }), 'linked skill')
        assert.strictEqual(linked.pack, `link:${source}`)
        assert.strictEqual(yield* fs.readLink(path.join(dirs.installed, 'antislop')), source)
        // Removing the installed link deletes the link only: the Nix-owned skill survives.
        yield* kernel.invoke(skillsRemove, { name: 'antislop', confirm: true })
        assert.isFalse(yield* fs.exists(path.join(dirs.installed, 'antislop')))
        assert.isTrue(yield* fs.exists(path.join(source, 'SKILL.md')))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )
})
