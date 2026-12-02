import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Exit, FileSystem, Layer, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { planRescue, type RescueReceipt, type RescueVerification, type ReviewedPath, verifyRescue } from '../recovery.ts'

/**
 * An attempt is rescued onto a disposable destination: a fresh worktree on the pinned commit, the preserved binary patch
 * applied, the untracked side payload copied in. The verifier is read-only and compares what the destination now holds
 * with the reviewed inventory — the exact owned paths, each with its SHA-256 or a deletion marker. Anything it cannot
 * account for (an unreviewed file, a symlink, an escaping path, a moved base, a missing or altered patch) is a hold, and
 * a hold hands nothing downstream.
 */

const host = { name: 'vibe-linux', transport: 'local' as const, repo: '/repo', worktrees: '/work', logs: '/logs', sessions: 1 }

const config = ['-c', 'user.name=Probe', '-c', 'user.email=probe@example.invalid', '-c', 'commit.gpgsign=false']

/** The reviewed verdict, narrowed; a hold here fails the test with the reasons it printed. */
const verifiedOf = (result: RescueVerification) => {
  if (result.verdict !== 'verified') throw new Error(`expected a verified receipt, got hold: ${result.reasons.join('; ')}`)
  return result
}

/** The held verdict, narrowed, and its reasons as one line so a case can name the reason it earned. */
const reasonsOf = (result: RescueVerification) => {
  if (result.verdict !== 'hold') throw new Error('expected a hold, got a verified receipt')
  // A hold is never a dispatch: nothing to run, only what a person must do next.
  expect('commands' in result).toBe(false)
  expect('resume' in result).toBe(false)
  expect(result.next.length).toBeGreaterThan(0)
  return result.reasons.join('\n')
}

describe('rescue receipts', () => {
  it.effect('verifies the rescued attempt on a disposable destination byte for byte, and holds on every unproven byte', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const digest = yield* Digest.Digest
      const root = yield* fs.makeTempDirectoryScoped()
      const attempt = path.join(root, 'attempt')
      const destination = path.join(root, 'destination')
      const payload = path.join(root, 'payload')
      const patchFile = path.join(root, 'attempt.patch')
      const absentPatch = path.join(root, 'never-written.patch')
      yield* fs.makeDirectory(attempt)

      const git = (cwd: string, args: readonly string[]) => spawner.exitCode(ChildProcess.make('git', [...config, '-C', cwd, ...args], { stdin: 'ignore' }))
      const read = (cwd: string, args: readonly string[]) => spawner.string(ChildProcess.make('git', [...config, '-C', cwd, ...args], { stdin: 'ignore' }))
      const writeString = (dir: string, name: string, body: string) => fs.writeFileString(path.join(dir, name), body)
      const writeBytes = (dir: string, name: string, body: Uint8Array) => fs.writeFile(path.join(dir, name), body)
      const sha256 = (bytes: Uint8Array) => digest.digestHex(Digest.sha256, bytes)
      const hashOf = (file: string) => Effect.flatMap(fs.readFile(file), sha256)

      // The pinned base: one tracked file the attempt leaves alone, one it deletes, and binary bytes it edits.
      const baseBytes = Uint8Array.from([0, 1, 2, 0, 255])
      const editedBytes = Uint8Array.from([0, 1, 2, 0, 254])
      yield* git(attempt, ['init', '-q', '-b', 'main'])
      yield* writeString(attempt, 'app.txt', 'alpha\nbeta\n')
      yield* writeString(attempt, 'gone.txt', 'the attempt deletes this file\n')
      yield* writeBytes(attempt, 'logo.bin', baseBytes)
      yield* git(attempt, ['add', '-A'])
      yield* git(attempt, ['commit', '-q', '-m', 'pinned'])
      const base = (yield* read(attempt, ['rev-parse', 'HEAD'])).trim()

      // The base is immutable: the attempt's branch moved on, and a later commit is not the base the receipt names.
      yield* writeString(attempt, 'chore.txt', 'committed after the pin\n')
      yield* git(attempt, ['add', 'chore.txt'])
      yield* git(attempt, ['commit', '-q', '-m', 'descendant'])
      const advanced = (yield* read(attempt, ['rev-parse', 'HEAD'])).trim()

      // The attempt: a binary edit, a new untracked file and a deletion — the three shapes a patch alone cannot carry.
      yield* writeBytes(attempt, 'logo.bin', editedBytes)
      yield* fs.makeDirectory(path.join(attempt, 'notes'))
      yield* writeString(path.join(attempt, 'notes'), 'new.txt', 'new bytes the patch never carries\n')
      yield* fs.remove(path.join(attempt, 'gone.txt'))

      // Preservation, as `planRescue` plans it: the binary patch of the tracked changes and the branch on the pinned base.
      const plan = planRescue({ source: host, worktree: attempt, patch: patchFile, branch: 'rescue-1', revision: base })
      expect(plan.base).toBe(base)
      const [diff, branch] = plan.commands
      const patch = yield* spawner.string(ChildProcess.make(diff!.program, [...diff!.args], { stdin: 'ignore' }))
      yield* fs.writeFileString(diff!.stdoutFile!, patch)
      expect(yield* spawner.exitCode(ChildProcess.make(branch!.program, [...branch!.args], { stdin: 'ignore' }))).toBe(0)
      // The side payload travels separately, because the patch carries tracked changes only.
      expect(patch).not.toContain('new.txt')
      yield* fs.makeDirectory(path.join(payload, 'notes'), { recursive: true })
      yield* fs.copyFile(path.join(attempt, 'notes', 'new.txt'), path.join(payload, 'notes', 'new.txt'))

      // The disposable destination: pinned base, patch applied, payload copied in.
      yield* git(attempt, ['worktree', 'add', '-q', destination, 'rescue-1'])
      expect(yield* fs.readFileString(path.join(destination, 'app.txt'))).toBe('alpha\nbeta\n')
      expect(Array.from(yield* fs.readFile(path.join(destination, 'logo.bin')))).toEqual(Array.from(baseBytes))
      expect(yield* fs.exists(path.join(destination, 'gone.txt'))).toBe(true)
      expect(yield* fs.exists(path.join(destination, 'notes', 'new.txt'))).toBe(false)
      expect(yield* git(destination, ['apply', patchFile])).toBe(0)
      yield* fs.makeDirectory(path.join(destination, 'notes'))
      yield* fs.copyFile(path.join(payload, 'notes', 'new.txt'), path.join(destination, 'notes', 'new.txt'))

      // The inventory a person reviews: the paths this attempt owns, each by its digest or its deletion marker. It is
      // read off the attempt and the returned payload, never off the destination it is about to be proved against.
      const reviewed: ReadonlyArray<ReviewedPath> = [
        { path: 'chore.txt', kind: 'file', sha256: yield* hashOf(path.join(attempt, 'chore.txt')) },
        { path: 'gone.txt', kind: 'deleted' },
        { path: 'logo.bin', kind: 'file', sha256: yield* hashOf(path.join(attempt, 'logo.bin')) },
        { path: 'notes/new.txt', kind: 'file', sha256: yield* hashOf(path.join(payload, 'notes', 'new.txt')) },
      ]
      const receipt: RescueReceipt = {
        identity: { order: 'MM15', run: 'run-1' },
        base,
        patch: patchFile,
        patchSha256: yield* hashOf(patchFile),
        root: destination,
        inventory: reviewed,
      }

      const verified = verifiedOf(yield* verifyRescue(receipt))
      expect(verified.identity).toEqual({ order: 'MM15', run: 'run-1' })
      expect(verified.base).toBe(base)
      expect(verified.files).toBe(3)
      expect(verified.deleted).toBe(1)
      // The receipt is a report: a verified one dispatches nothing either.
      expect('commands' in verified).toBe(false)

      // One omitted read: the restored root holds a file the review never named.
      const omitted = yield* verifyRescue({ ...receipt, inventory: reviewed.filter(entry => entry.path !== 'notes/new.txt') })
      expect(reasonsOf(omitted)).toContain('unknown-read: notes/new.txt')

      // The same, for a file the destination grows on its own.
      yield* writeString(path.join(destination, 'notes'), 'extra.txt', 'nobody reviewed these bytes\n')
      expect(reasonsOf(yield* verifyRescue(receipt))).toContain('unknown-read: notes/extra.txt')
      yield* fs.remove(path.join(destination, 'notes', 'extra.txt'))

      // A moved base: the destination is on the pinned commit, and the receipt's base must be that commit.
      const moved = yield* verifyRescue({ ...receipt, base: advanced })
      expect(reasonsOf(moved)).toContain('base:')
      expect(reasonsOf(moved)).toContain(advanced)

      // A missing patch, and a patch the review never hashed.
      expect(reasonsOf(yield* verifyRescue({ ...receipt, patch: absentPatch }))).toContain('patch:')
      expect(reasonsOf(yield* verifyRescue({ ...receipt, patchSha256: yield* sha256(Uint8Array.from([1, 2, 3])) }))).toContain('patch:')

      // Bytes the review did not see: another edit is a digest hold, the pinned base's bytes are a revert, and the
      // attempted bytes verify again.
      yield* writeBytes(destination, 'logo.bin', Uint8Array.from([9, 9, 9]))
      expect(reasonsOf(yield* verifyRescue(receipt))).toContain('digest: logo.bin')
      yield* writeBytes(destination, 'logo.bin', baseBytes)
      expect(reasonsOf(yield* verifyRescue(receipt))).toContain('reverted: logo.bin')
      yield* writeBytes(destination, 'logo.bin', editedBytes)
      expect(verifiedOf(yield* verifyRescue(receipt)).files).toBe(3)

      // The side payload deleted: an owned file the destination cannot show is a hold, never a resume.
      yield* fs.remove(path.join(destination, 'notes', 'new.txt'))
      expect(reasonsOf(yield* verifyRescue(receipt))).toContain('missing: notes/new.txt')
      yield* fs.copyFile(path.join(payload, 'notes', 'new.txt'), path.join(destination, 'notes', 'new.txt'))

      // A reviewed deletion the destination never applied: the path is back to the pinned base's bytes.
      expect(yield* git(destination, ['checkout', base, '--', 'gone.txt'])).toBe(0)
      expect(reasonsOf(yield* verifyRescue(receipt))).toContain('undeleted: gone.txt')
      expect(yield* git(destination, ['reset', '-q', '--', 'gone.txt'])).toBe(0)
      yield* fs.remove(path.join(destination, 'gone.txt'))
      expect(verifiedOf(yield* verifyRescue(receipt)).deleted).toBe(1)

      // An inventory path that escapes the destination is refused before it is ever read.
      expect(reasonsOf(yield* verifyRescue({ ...receipt, inventory: [...reviewed, { path: '../outside.txt', kind: 'deleted' }] }))).toContain(
        'escape: ../outside.txt',
      )
      expect(reasonsOf(yield* verifyRescue({ ...receipt, inventory: [...reviewed, { path: '/etc/hosts', kind: 'deleted' }] }))).toContain('escape: /etc/hosts')

      // A symlink where a file belongs, pointing outside the root: a hold, and the last mutation this test makes.
      yield* fs.remove(path.join(destination, 'notes', 'new.txt'))
      yield* fs.symlink('/etc/hosts', path.join(destination, 'notes', 'new.txt'))
      expect(reasonsOf(yield* verifyRescue(receipt))).toContain('symlink: notes/new.txt')
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, Digest.layerWebCrypto))),
  )

  it.effect('refuses a receipt it could not have verified, before reading anything', () =>
    Effect.gen(function* () {
      const digest = yield* Digest.Digest
      const digestOf = (body: string) => digest.digestHex(Digest.sha256, new TextEncoder().encode(body))
      const sha = yield* digestOf('alpha\n')
      const receipt: RescueReceipt = {
        identity: { order: 'MM15', run: 'run-1' },
        base: '0b6c5a94d3f2e1a8c7b60d5e4f3a2b1c0d9e8f7a',
        patch: '/tmp/attempt.patch',
        patchSha256: sha,
        root: '/tmp/destination',
        inventory: [{ path: 'app.txt', kind: 'file', sha256: sha }],
      }
      const refused = (input: RescueReceipt) => Effect.exit(verifyRescue(input))

      // A well-formed receipt is answered, not refused: the paths it names simply do not exist here, which is a hold.
      expect(Exit.isSuccess(yield* refused(receipt))).toBe(true)

      // Identity is a name, not a path or a shell fragment.
      expect(Exit.isFailure(yield* refused({ ...receipt, identity: { order: 'MM15 ../x', run: 'run-1' } }))).toBe(true)
      expect(Exit.isFailure(yield* refused({ ...receipt, identity: { order: 'MM15', run: '' } }))).toBe(true)
      // The base is a full immutable commit, never a symbolic ref or an abbreviation.
      for (const base of ['HEAD', 'main', 'refs/heads/main', '0b6c5a9', '', '0b6c5a94d3f2e1a8c7b60d5e4f3a2b1c0d9e8f7ag'])
        expect(Exit.isFailure(yield* refused({ ...receipt, base }))).toBe(true)
      // Paths are absolute, and a review is one entry per path.
      expect(Exit.isFailure(yield* refused({ ...receipt, root: 'destination' }))).toBe(true)
      expect(Exit.isFailure(yield* refused({ ...receipt, patch: 'attempt.patch' }))).toBe(true)
      expect(Exit.isFailure(yield* refused({ ...receipt, patchSha256: sha.slice(0, 8) }))).toBe(true)
      // A file entry without a digest proves no bytes, and two entries for one path prove two different things.
      expect(Exit.isFailure(yield* refused({ ...receipt, inventory: [{ path: 'app.txt', kind: 'file' }] }))).toBe(true)
      expect(
        Exit.isFailure(
          yield* refused({
            ...receipt,
            inventory: [
              { path: 'app.txt', kind: 'file', sha256: sha },
              { path: 'app.txt', kind: 'deleted' },
            ],
          }),
        ),
      ).toBe(true)
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, Digest.layerWebCrypto))),
  )
})
