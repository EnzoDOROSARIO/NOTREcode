/* oxlint-disable antislop/no-export-bag -- one recovery module: the preservation plan, the receipt verifier and the KeepAlive renderer are read together by the lead, the rescue test and the operator, and this order's Own list allows no second file. */
import { Effect, FileSystem, Option, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { PlatformError } from 'effect/PlatformError'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { Host } from './config.ts'

const token = (value: string) => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) || value.includes('..') || value.endsWith('.')) {
    throw new Error('Expected a safe nonempty token')
  }
  return value
}

const path = (value: string) => {
  if (!value.startsWith('/') || /[\0\r\n]/.test(value)) throw new Error('Expected an absolute path without control characters')
  return value
}

/**
 * A commit's object name cannot move. A symbolic ref (`HEAD`, a branch, a tag, `refs/heads/x`, `HEAD~1`) resolves to a
 * different commit in every worktree it is read in, so the branch and the patch would describe two different bases.
 */
const commit = (value: string) => {
  if (!/^[0-9a-f]{7,64}$/.test(value)) throw new Error('Expected a pinned commit id, never a symbolic ref')
  return value
}

/** Preservation only; resumption is blocked until `verifyRescue` reports `verified` for this exact attempt. */
export const planRescue = (options: {
  readonly source: Host
  readonly worktree: string
  readonly patch: string
  readonly branch: string
  readonly revision: string
}) => {
  const worktree = path(options.worktree)
  const patch = path(options.patch)
  const branch = token(options.branch)
  const base = commit(options.revision)
  return {
    base,
    commands: [
      { host: options.source.name, program: 'git', args: ['-C', worktree, 'diff', '--binary', base], stdoutFile: patch },
      { host: options.source.name, program: 'git', args: ['-C', worktree, 'branch', branch, base] },
    ],
    blocked: [
      'Preserve and verify untracked and ignored files separately; the patch contains tracked changes only.',
      'The branch and the patch share one pinned commit: whatever the worktree committed after it, and its uncommitted tracked edits, both ride in the patch.',
      'Transfer and verify the branch and patch on the destination, then apply the patch and verify the worktree before resuming.',
    ],
  }
}

/** A commit's object name cannot move; the base a rescue was pinned to is always a full one, never a symbolic ref. */
const fullCommit = (value: string) => {
  if (!/^[0-9a-f]{40}$/u.test(value)) throw new Error('Expected a full pinned commit id')
  return value
}

/** A lowercase hex SHA-256: the digest a reviewed byte, patch or inventory entry is recorded by. */
const sha256Hex = (value: string) => {
  if (!/^[0-9a-f]{64}$/u.test(value)) throw new Error('Expected a lowercase hex SHA-256')
  return value
}

/** One owned path of the attempt, as the reviewer records it: the bytes' SHA-256, or the marker that the attempt removed it. */
export interface ReviewedPath {
  /** Relative to the worktree root, `/`-separated, never absolute and never `..`. */
  readonly path: string
  /** `file` carries the reviewed bytes' digest; `deleted` records that the attempt removed a path the base still holds. */
  readonly kind: 'file' | 'deleted'
  readonly sha256?: string
}

/** What a verifier is handed: the attempt's identity, its pinned base, the preserved patch and the reviewed inventory. */
export interface RescueReceipt {
  /** The order and run this attempt belongs to, so the receipt names the work it is about and nothing else. */
  readonly identity: { readonly order: string; readonly run: string }
  readonly base: string
  /** The preserved binary patch, an absolute path on the verifying machine. It carries tracked changes only. */
  readonly patch: string
  readonly patchSha256: string
  /** The clean restored destination: a fresh worktree on the pinned base, patch applied, side payload copied in. */
  readonly root: string
  readonly inventory: ReadonlyArray<ReviewedPath>
}

/**
 * `verified` names the attempt whose bytes were reproduced, so a resume can be tied to it; `hold` lists every reason the
 * destination does not prove those bytes and hands nothing downstream — no command, no claim, no requeue.
 */
export type RescueVerification =
  | {
      readonly verdict: 'verified'
      readonly identity: { readonly order: string; readonly run: string }
      readonly base: string
      readonly patchSha256: string
      readonly files: number
      readonly deleted: number
    }
  | {
      readonly verdict: 'hold'
      readonly reasons: ReadonlyArray<string>
      /** What a person does next; the attempt stays blocked until this verifier reports `verified`. */
      readonly next: string
    }

const holdNext =
  'Leave the attempt blocked and keep the drain, cache and host evidence: recover the missing bytes from the worker, re-review the owned inventory, then verify a fresh disposable destination. A requeue waits until the old attempt is fenced, and a fresh CLI session on another holder needs the owner.'

const hold = (reasons: ReadonlyArray<string>): RescueVerification => ({ verdict: 'hold', reasons, next: holdNext })

/** A path a reviewer may name: relative, `/`-separated, no `..` segment and no control character. */
const insideRoot = (value: string) =>
  value !== '' && !value.startsWith('/') && !value.split('/').includes('..') && !Array.from(value).some(character => character.charCodeAt(0) < 32)

/** One path the destination holds or lacks, with the digest the comparison needs. */
interface Entry {
  readonly kind: 'file' | 'deleted'
  readonly sha256?: string
}

interface Walked {
  readonly path: string
  readonly type: string
}

/** The part of the digest service a receipt needs: SHA-256 as lowercase hex. */
type DigestShape = {
  readonly digestHex: (algorithm: Digest.Algorithm, data: Uint8Array) => Effect.Effect<string>
}

const hashFile = Effect.fn('rescue hash file')(function* (fs: FileSystem.FileSystem, digest: DigestShape, file: string) {
  return yield* digest.digestHex(Digest.sha256, yield* fs.readFile(file))
})

/** Every file under the restored root with its own type, leaving out Git's own metadata: `.git` is how a worktree points at its base, never part of the attempt. */
const walkInto: (fs: FileSystem.FileSystem, paths: Path.Path, root: string, prefix: string) => Effect.Effect<ReadonlyArray<Walked>, PlatformError> = Effect.fn(
  'rescue walk root',
)(function* (fs: FileSystem.FileSystem, paths: Path.Path, root: string, prefix: string) {
  const entries = yield* fs.readDirectoryEntries(prefix === '' ? root : paths.join(root, prefix))
  const found: Array<Walked> = []
  for (const entry of entries) {
    if (entry.name === '.git') continue
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    const type = entry.type === 'Unknown' ? (yield* fs.lstat(paths.join(root, relative))).type : entry.type
    if (type === 'Directory') found.push(...(yield* walkInto(fs, paths, root, relative)))
    else found.push({ path: relative, type })
  }

  return found
})

/**
 * Compare the attempt, restored on a disposable destination, with the inventory a person reviewed.
 *
 * `planRescue` preserves the binary patch of the tracked changes and says in its `blocked` list what a patch cannot
 * carry (untracked and ignored files); the reviewer records the rest by hand. This verifier is the other half of that
 * receipt, and it is read-only: nothing is written, applied, claimed or requeued. It requires the destination to sit on
 * the pinned base commit, the preserved patch to hash to the reviewed digest, and the destination's whole change set
 * against that base — tracked and untracked alike — to be exactly the reviewed inventory with equal bytes. Every byte it
 * cannot account for holds the rescue: an unreviewed file, a reviewed file it cannot find, a different digest, a symlink,
 * a path outside the root, a moved base, a missing or altered patch.
 *
 * A hold is not a verdict on the attempt; it says these bytes were not reconstructed, which is what keeps a worker-only
 * salvage from being resumed as if they had been.
 */
export const verifyRescue = Effect.fn('rescue verify attempt')(function* (receipt: RescueReceipt) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const digest = yield* Digest.Digest

  // The receipt's own shape is checked first: a malformed one proves nothing, so it is refused rather than held.
  const identity = { order: token(receipt.identity.order), run: token(receipt.identity.run) }
  const base = fullCommit(receipt.base)
  const patchFile = path(receipt.patch)
  const root = paths.resolve(path(receipt.root))
  const reviewedPatch = sha256Hex(receipt.patchSha256)

  const reviewed = new Map<string, Entry>()
  const escaped: Array<string> = []
  for (const entry of receipt.inventory) {
    if (reviewed.has(entry.path)) throw new Error(`A reviewed inventory names ${entry.path} twice`)
    if (!insideRoot(entry.path)) {
      escaped.push(entry.path)
      continue
    }
    if (entry.kind === 'file') {
      if (entry.sha256 === undefined) throw new Error(`A reviewed file names no SHA-256 for ${entry.path}`)
      reviewed.set(entry.path, { kind: 'file', sha256: sha256Hex(entry.sha256) })
    } else {
      if (entry.sha256 !== undefined) throw new Error(`A reviewed deletion names a SHA-256 for ${entry.path}`)
      reviewed.set(entry.path, { kind: 'deleted' })
    }
  }
  if (escaped.length > 0) return hold(escaped.map(value => `escape: ${value} is not a path inside the restored root`))

  // The patch is a reviewed artefact: missing or altered, the destination cannot be proved.
  if (!(yield* fs.exists(patchFile))) return hold([`patch: the preserved patch is missing at ${patchFile}`])
  const patchDigest = yield* hashFile(fs, digest, patchFile)
  if (patchDigest !== reviewedPatch) return hold([`patch: ${patchFile} hashes to ${patchDigest}, not the reviewed ${reviewedPatch}`])

  if (!(yield* fs.exists(root))) return hold([`root: the restored destination is missing at ${root}`])
  const rootInfo = yield* fs.lstat(root)
  if (rootInfo.type !== 'Directory') return hold([`root: ${root} is a ${rootInfo.type}, not a directory`])

  const git = (args: ReadonlyArray<string>) => ChildProcess.make('git', ['-C', root, ...args], { stdin: 'ignore' })
  if ((yield* spawner.exitCode(git(['rev-parse', '--is-inside-work-tree']))) !== 0)
    return hold([`base: ${root} is not a Git worktree, so it cannot prove the pinned base`])
  const head = (yield* spawner.string(git(['rev-parse', 'HEAD']))).trim()
  if (head !== base) return hold([`base: the restored destination is on ${head}, not the pinned ${base}`])

  // Everything the destination changed against the pinned base, tracked and untracked alike, is what the attempt is.
  const diff = git(['diff', '--name-only', '--no-renames', '-z', base])
  if ((yield* spawner.exitCode(diff)) !== 0) return hold([`base: ${root} cannot be compared with the pinned ${base}`])
  const changed = (yield* spawner.string(diff)).split('\0').filter(Boolean)
  const baseTree = new Set((yield* spawner.string(git(['ls-tree', '-r', '-z', '--name-only', base]))).split('\0').filter(Boolean))

  const holds: Array<string> = []
  const actual = new Map<string, Entry>()
  for (const relative of changed) {
    const info = yield* Effect.option(fs.lstat(paths.join(root, relative)))
    if (Option.isNone(info)) {
      actual.set(relative, { kind: 'deleted' })
      continue
    }
    if (info.value.type === 'SymbolicLink') {
      holds.push(`symlink: ${relative} is a symbolic link, not the reviewed bytes`)
      continue
    }
    if (info.value.type !== 'File') {
      holds.push(`type: ${relative} is a ${info.value.type}, not a file`)
      continue
    }
    actual.set(relative, { kind: 'file', sha256: yield* hashFile(fs, digest, paths.join(root, relative)) })
  }
  for (const walked of yield* walkInto(fs, paths, root, '')) {
    if (baseTree.has(walked.path) || changed.includes(walked.path)) continue
    if (walked.type === 'SymbolicLink') {
      holds.push(`symlink: ${walked.path} is a symbolic link, not the reviewed bytes`)
      continue
    }
    if (walked.type !== 'File') {
      holds.push(`type: ${walked.path} is a ${walked.type}, not a file`)
      continue
    }
    actual.set(walked.path, { kind: 'file', sha256: yield* hashFile(fs, digest, paths.join(root, walked.path)) })
  }

  for (const [relative, entry] of actual) {
    const expected = reviewed.get(relative)
    if (expected === undefined) holds.push(`unknown-read: ${relative} is in the restored root but not in the reviewed inventory`)
    else if (expected.kind !== entry.kind) holds.push(`kind: ${relative} is a ${entry.kind}, reviewed as a ${expected.kind}`)
    else if (entry.kind === 'file' && entry.sha256 !== expected.sha256)
      holds.push(`digest: ${relative} hashes to ${entry.sha256}, not the reviewed ${expected.sha256}`)
  }
  for (const [relative, entry] of reviewed) {
    if (actual.has(relative)) continue
    if (entry.kind === 'deleted') holds.push(`undeleted: ${relative} matches the pinned base, so the reviewed deletion was not applied`)
    else if (baseTree.has(relative)) holds.push(`reverted: ${relative} matches the pinned base, not the reviewed bytes`)
    else holds.push(`missing: ${relative} is not in the restored root`)
  }
  if (holds.length > 0) return hold(holds)

  const entries = Array.from(actual.values())
  return {
    verdict: 'verified' as const,
    identity,
    base,
    patchSha256: reviewedPatch,
    files: entries.filter(entry => entry.kind === 'file').length,
    deleted: entries.filter(entry => entry.kind === 'deleted').length,
  }
})

const xml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')

/** Render a launch agent; installation, bootstrap and service verification remain caller responsibilities. */
export const renderKeepAlive = (options: {
  readonly label: string
  readonly program: string
  readonly args: readonly string[]
  readonly workingDirectory: string
  readonly stdout: string
  readonly stderr: string
}): string => {
  const label = token(options.label)
  const values = [path(options.program), ...options.args]
  if (
    values.some(value =>
      Array.from(value).some(character => {
        const code = character.charCodeAt(0)
        return code < 32 && code !== 9 && code !== 10 && code !== 13
      }),
    )
  )
    throw new Error('Invalid plist control character')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${xml(label)}</string>\n<key>ProgramArguments</key><array>${values.map(value => `<string>${xml(value)}</string>`).join('')}</array>\n<key>WorkingDirectory</key><string>${xml(path(options.workingDirectory))}</string>\n<key>StandardOutPath</key><string>${xml(path(options.stdout))}</string>\n<key>StandardErrorPath</key><string>${xml(path(options.stderr))}</string>\n<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>\n</dict></plist>\n`
}
