import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Digest } from 'effect/crypto'
import { Effect, FileSystem, Layer, Path, Schema, Stream, type Scope } from 'effect'
import { type OrdersRequest } from '../../../plugins/plans/src/contracts.ts'
import { PlanOrders } from '../../../plugins/plans/src/orders.ts'
import { LegacyReceipt } from '../order-handoff.ts'

/**
 * The one-way legacy hand-off, driven through the tool's own CLI on real JJ workspaces and imported on the owner's side.
 *
 * A worker whose deploy key is read-only never pushes: it commits one attempt, and the tool proves that attempt is the
 * one a legacy lander may become — a clean empty child over a nonempty, linear, fully owned attempt, named by an exact
 * canary branch — before printing the five-field receipt. Everything after that is the operator's: fetch the exact
 * commit through a read-only staging transport, compare the whole SHA, push the named branch without force and verify
 * the writer's ref. This test scripts that guarded import too, so the receipt is proved consumable, not just printable.
 */

const repository = new URL('../../../', import.meta.url)

const jjEnvironment = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' }

/** The one branch a receipt may name here: the M12 batch-4 canary lane, written out rather than matched as `gm*`. */
const canaryBranch = 'gm12-4-legacy-handoff-receipt'

const ownedPath = 'tooling/fleet-lead/order-handoff.ts'

interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/** One command, its two streams and its exit code: setup, the tool and the owner's git all run through it. */
const run = (argv: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(argv[0] ?? '', argv.slice(1), { cwd, env: { ...process.env, ...jjEnvironment }, extendEnv: true, stdin: 'ignore' }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )

        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Ran
      }),
    )
  })

/** One command whose success is setup: a non-zero exit dies with both streams instead of failing a later assertion. */
const ok = (argv: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const answer = yield* run(argv, cwd)
    if (answer.exitCode !== 0) return yield* Effect.die(new Error(`${argv.join(' ')} exited ${answer.exitCode}: ${answer.stderr}`))

    return answer.stdout.trim()
  })

/** `jj --no-pager --color never <args>` in `cwd`. */
const jj = (args: ReadonlyArray<string>, cwd: string) => ok(['jj', '--no-pager', '--color', 'never', ...args], cwd)

/** `git <args>` in `cwd`; a bare repository is named with `--git-dir`. */
const git = (args: ReadonlyArray<string>, cwd: string) => ok(['git', ...args], cwd)

/** The tool as an operator runs it: `node tooling/fleet-lead/order-handoff.ts <packet> <key> <workspace> <mode> …`. */
const runTool = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const tool = yield* path.fromFileUrl(new URL('tooling/fleet-lead/order-handoff.ts', repository))
    return yield* run([process.execPath, tool, ...args], cwd)
  })

/** The packet `plans.previewOrders` would answer, from the preview's own encoder and digest. */
const packetFor = (input: { readonly base: string; readonly landing: string; readonly orders: OrdersRequest['orders'] }) =>
  Effect.gen(function* () {
    const request: OrdersRequest = { version: 1, title: 'Batch R22 hand-off proof', landing: input.landing, base: input.base, orders: input.orders }
    const refusal = PlanOrders.refusalOf(request)
    if (refusal !== null) return yield* Effect.die(new Error(`the fixture packet is refused by the preview: ${refusal.message}`))
    const packet = PlanOrders.packetOf(request)
    const digest = yield* Digest.Digest
    const digestHex = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(PlanOrders.canonicalTextOf(packet)))

    return { ...packet, digest: digestHex }
  })

/** One order, with the fields a scenario does not vary filled in. */
const order = (own: ReadonlyArray<string>, overrides: Partial<OrdersRequest['orders'][number]> = {}): OrdersRequest['orders'][number] => ({
  key: 'handoff',
  itemId: 'b-handoff',
  title: 'Hand the order over',
  own,
  instructions: 'Write the owned file, then prove it with the focused check the order names.',
  agent: 'codex',
  ...overrides,
})

type PreviewPacket = ReturnType<typeof PlanOrders.packetOf> & { readonly digest: string }

/** Writes the packet to a scratch directory outside the workspace, as an operator would. */
const packetFile = (packet: PreviewPacket) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-packet-' })
    const file = path.join(directory, 'packet.json')
    yield* fs.writeFileString(file, JSON.stringify(packet))

    return file
  })

interface Workspace {
  readonly root: string
  readonly landing: string
  readonly base: string
}

/** A project repository whose landing bookmark sits on one base commit, with an empty working-copy change on top. */
const scratchWorkspace = (input: { readonly files?: Readonly<Record<string, string>> } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-legacy-' })
    const landing = 'gr9-22-reviewed-order-handoff'
    yield* jj(['git', 'init'], root)
    for (const [file, content] of Object.entries(input.files ?? { 'README.md': 'base\n', [ownedPath]: 'old\n' })) {
      const target = path.join(root, file)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFileString(target, content)
    }
    yield* jj(['describe', '-m', 'base'], root)
    yield* jj(['bookmark', 'create', 'main', '-r', '@'], root)
    yield* jj(['bookmark', 'create', landing, '-r', '@'], root)
    const base = yield* jj(['log', '--no-graph', '-r', `bookmarks(exact:"${landing}")`, '-T', 'commit_id'], root)
    yield* jj(['new'], root)

    return { root, landing, base } satisfies Workspace
  })

/** Writes one file under the workspace root, creating its parent directories: the executor's edit stand-in. */
const write = (root: string, file: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = path.join(root, file)
    yield* fs.makeDirectory(path.dirname(target), { recursive: true })
    yield* fs.writeFileString(target, content)
  })

/**
 * One committed attempt over the base: the files are written into the working copy, described as a real commit, and a
 * fresh empty child is created on top — the shape a worker leaves behind when it never runs a push.
 */
const commitAttempt = (root: string, files: Readonly<Record<string, string>>, message = 'the reviewed attempt') =>
  Effect.gen(function* () {
    for (const [file, content] of Object.entries(files)) yield* write(root, file, content)
    yield* jj(['describe', '-m', message], root)
    const tip = yield* jj(['log', '--no-graph', '-r', '@', '-T', 'commit_id'], root)
    yield* jj(['new'], root)

    return tip
  })

const decodeReceipt = Schema.decodeUnknownSync(Schema.fromJsonString(LegacyReceipt))

/** The one receipt the tool printed, decoded with excess properties refused, and the line count that bounds it. */
const receiptOf = (ran: Ran) => {
  assert.strictEqual(ran.exitCode, 0, `the receipt was refused: ${ran.stderr}`)
  const lines = ran.stdout.split('\n').filter(line => line !== '')
  assert.lengthOf(lines, 1, `the receipt mode printed more than one line: ${ran.stdout}`)
  return decodeReceipt(lines[0] ?? '', { onExcessProperty: 'error' })
}

const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices | Digest.Digest>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), Layer.merge(NodeServices.layer, Digest.layerWebCrypto))), timeout)

describe('order hand-off: the legacy receipt', () => {
  live(
    'prints one receipt pinning the base, the checked tip and the operator’s exact canary branch',
    () =>
      Effect.gen(function* () {
        const workspace = yield* scratchWorkspace()
        const packet = yield* packetFor({ base: workspace.base, landing: workspace.landing, orders: [order([ownedPath])] })
        const file = yield* packetFile(packet)
        const tip = yield* commitAttempt(workspace.root, { [ownedPath]: 'export const reviewed = true\n' })

        const ran = yield* runTool([file, 'handoff', workspace.root, 'legacy-receipt', canaryBranch], workspace.root)
        const receipt = receiptOf(ran)
        // The receipt is data one legacy lander consumes: five fields, in this order, and nothing else.
        assert.deepStrictEqual(Object.keys(receipt), ['orderKey', 'digest', 'base', 'tip', 'branch'])
        assert.strictEqual(receipt.orderKey, 'handoff')
        assert.strictEqual(receipt.digest, packet.digest, 'the receipt names the packet it was checked against')
        assert.strictEqual(receipt.base, workspace.base, 'the base is the pinned source commit the attempt sits on')
        assert.strictEqual(receipt.tip, tip, 'the tip is the reviewed attempt commit, not a bookmark and not the empty child')
        assert.strictEqual(receipt.branch, canaryBranch)
        assert.match(receipt.tip, /^[0-9a-f]{40}$/u)
        assert.notStrictEqual(receipt.tip, receipt.base)
        assert.strictEqual(ran.stderr, '', 'a clean receipt says nothing on stderr')

        // Printing it moved nothing: the landing bookmark is where the packet said and no canary branch exists yet.
        const landingTip = yield* jj(['log', '--no-graph', '-r', `bookmarks(exact:"${workspace.landing}")`, '-T', 'commit_id'], workspace.root)
        assert.strictEqual(landingTip, workspace.base)
        const bookmarks = yield* jj(['bookmark', 'list', '-T', 'name ++ "\\n"'], workspace.root)
        assert.deepStrictEqual(bookmarks.split('\n').sort(), [workspace.landing, 'main'], 'this tool creates no branch: it only names one')
      }),
    60_000,
  )

  live(
    'refuses a dirty working copy: the legacy lander only ever fetches a committed attempt',
    () =>
      Effect.gen(function* () {
        const workspace = yield* scratchWorkspace()
        const packet = yield* packetFor({ base: workspace.base, landing: workspace.landing, orders: [order([ownedPath])] })
        const file = yield* packetFile(packet)
        yield* commitAttempt(workspace.root, { [ownedPath]: 'export const reviewed = true\n' })
        // An edit left in the empty child: exporting the tip would hand over a commit that does not carry it.
        yield* write(workspace.root, ownedPath, 'export const reviewed = true\nexport const uncommitted = true\n')

        const ran = yield* runTool([file, 'handoff', workspace.root, 'legacy-receipt', canaryBranch], workspace.root)
        assert.strictEqual(ran.exitCode, 4, 'a dirty attempt is a refused hand-off')
        assert.strictEqual(ran.stdout, '', 'a refusal prints no receipt')
        assert.include(ran.stderr, 'uncommitted changes')
        assert.include(ran.stderr, 'jj new', 'the refusal names the recovery, not a JSON file')
      }),
    60_000,
  )

  live(
    'refuses an empty attempt rather than export a commit that changes nothing',
    () =>
      Effect.gen(function* () {
        const workspace = yield* scratchWorkspace()
        const packet = yield* packetFor({ base: workspace.base, landing: workspace.landing, orders: [order([ownedPath])] })
        const file = yield* packetFile(packet)

        const ran = yield* runTool([file, 'handoff', workspace.root, 'legacy-receipt', canaryBranch], workspace.root)
        assert.strictEqual(ran.exitCode, 4)
        assert.strictEqual(ran.stdout, '')
        assert.include(ran.stderr, 'changes nothing')
      }),
    60_000,
  )

  live(
    'refuses a changed path the order does not own, and a merge it cannot pin to one commit',
    () =>
      Effect.gen(function* () {
        const workspace = yield* scratchWorkspace({ files: { 'README.md': 'base\n', [ownedPath]: 'old\n', 'docs/keep.md': 'keep\n' } })
        const packet = yield* packetFor({ base: workspace.base, landing: workspace.landing, orders: [order([ownedPath])] })
        const file = yield* packetFile(packet)

        // One owned file and one stray: the review's own ownership verdict is what the receipt mode reuses.
        yield* commitAttempt(workspace.root, { [ownedPath]: 'export const reviewed = true\n', 'docs/keep.md': 'changed\n' })
        const unowned = yield* runTool([file, 'handoff', workspace.root, 'legacy-receipt', canaryBranch], workspace.root)
        assert.strictEqual(unowned.exitCode, 4)
        assert.strictEqual(unowned.stdout, '')
        assert.include(unowned.stderr, 'docs/keep.md')
        assert.include(unowned.stderr, 'Revert, move or commit only what the order owns')

        // A merge inside the attempt: every commit from the base to the tip has one parent, or that tip is not the work.
        // Both sides stay inside the order's paths, so ownership is not what refuses this one.
        const merging = yield* scratchWorkspace()
        const mergingPacket = yield* packetFor({ base: merging.base, landing: merging.landing, orders: [order([ownedPath, 'docs/other.md'])] })
        const mergingFile = yield* packetFile(mergingPacket)
        yield* jj(['new', 'main'], merging.root)
        yield* write(merging.root, ownedPath, 'export const side = true\n')
        yield* jj(['describe', '-m', 'side'], merging.root)
        const side = yield* jj(['log', '--no-graph', '-r', '@', '-T', 'commit_id'], merging.root)
        yield* jj(['new', 'main'], merging.root)
        yield* write(merging.root, 'docs/other.md', 'other\n')
        yield* jj(['describe', '-m', 'other'], merging.root)
        yield* jj(['new', side, '@'], merging.root)
        yield* jj(['describe', '-m', 'merge both'], merging.root)
        yield* jj(['new'], merging.root)

        const nonLinear = yield* runTool([mergingFile, 'handoff', merging.root, 'legacy-receipt', canaryBranch], merging.root)
        assert.strictEqual(nonLinear.exitCode, 4)
        assert.strictEqual(nonLinear.stdout, '')
        assert.include(nonLinear.stderr, 'is not linear')
      }),
    60_000,
  )

  live(
    'refuses an out-of-lane branch name and a missing one, without reading the attempt as a licence',
    () =>
      Effect.gen(function* () {
        const workspace = yield* scratchWorkspace()
        const packet = yield* packetFor({ base: workspace.base, landing: workspace.landing, orders: [order([ownedPath])] })
        const file = yield* packetFile(packet)
        yield* commitAttempt(workspace.root, { [ownedPath]: 'export const reviewed = true\n' })

        for (const branch of ['main', 'feature/legacy', 'gm4-git', 'gm12-4-Legacy_Handoff', 'gm12-5-other-lane', 'gm12-4-legacy-handoff-receipt/extra']) {
          const ran = yield* runTool([file, 'handoff', workspace.root, 'legacy-receipt', branch], workspace.root)
          assert.strictEqual(ran.exitCode, 4, `${branch} is not a canary lane a receipt may name`)
          assert.strictEqual(ran.stdout, '', 'an out-of-lane name prints no receipt')
          assert.include(ran.stderr, 'canary lane')
          assert.include(ran.stderr, canaryBranch, 'the refusal names a lane the operator can copy')
        }

        const missing = yield* runTool([file, 'handoff', workspace.root, 'legacy-receipt'], workspace.root)
        assert.strictEqual(missing.exitCode, 2, 'a receipt without a branch is a usage error')
        assert.include(missing.stderr, 'Usage')
      }),
    60_000,
  )
})

/** The owner-side import's answer: the branch was created from the receipt's commit, or already carried it. */
interface Imported {
  readonly status: 'imported' | 'present'
  readonly tip: string
}

interface ImportRefusal {
  readonly status: 'refused'
  readonly why: string
}

/**
 * The operator's guarded import, scripted: fetch the receipt's commit through a read-only staging ref into the owner's
 * own repository, compare the whole SHA, refuse a branch the writer already disagrees on, then push that one branch
 * without force and verify the writer's ref carries the tip. No writer credential ever reaches the worker.
 */
const guardedImport = (input: { readonly receipt: typeof LegacyReceipt.Type; readonly staging: string; readonly writer: string; readonly owner: string }) =>
  Effect.gen(function* () {
    const { receipt, staging, writer, owner } = input
    yield* git(['fetch', '--quiet', staging, `refs/heads/staging-${receipt.branch}`], owner)
    const fetched = yield* git(['rev-parse', 'FETCH_HEAD'], owner)
    if (fetched !== receipt.tip)
      return { status: 'refused', why: `the staging transport carried ${fetched}, not the receipt’s ${receipt.tip}` } satisfies ImportRefusal

    // The writer's own ref decides: an existing branch that disagrees is never overwritten, not even by a fast-forward.
    const existing = yield* run(['git', '--git-dir', writer, 'rev-parse', '--verify', '--quiet', `refs/heads/${receipt.branch}`], owner)
    if (existing.exitCode === 0) {
      const tip = existing.stdout.trim()
      if (tip !== receipt.tip) return { status: 'refused', why: `the writer already has ${receipt.branch} at ${tip}` } satisfies ImportRefusal
      return { status: 'present', tip } satisfies Imported
    }
    yield* git(['push', '--quiet', writer, `${receipt.tip}:refs/heads/${receipt.branch}`], owner)
    const pushed = yield* git(['--git-dir', writer, 'rev-parse', `refs/heads/${receipt.branch}`], owner)

    if (pushed !== receipt.tip) return { status: 'refused', why: `the writer’s ref settled at ${pushed}` } satisfies ImportRefusal
    return { status: 'imported', tip: pushed } satisfies Imported
  })

/** One bare repository: the writer's origin, or the read-only staging transport the worker may push one ref to. */
const bareRepository = (root: string, name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const directory = path.join(root, name)
    yield* git(['init', '--bare', '--quiet', directory], root)

    return directory
  })

describe('order hand-off: the owner imports the receipt it was given', () => {
  live(
    'fetches the exact commit through a read-only staging ref and lands it on the writer at the identical SHA',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-owner-' })
        const workspace = yield* scratchWorkspace()
        const packet = yield* packetFor({ base: workspace.base, landing: workspace.landing, orders: [order([ownedPath])] })
        const file = yield* packetFile(packet)
        const tip = yield* commitAttempt(workspace.root, { [ownedPath]: 'export const reviewed = true\n' })
        const receipt = receiptOf(yield* runTool([file, 'handoff', workspace.root, 'legacy-receipt', canaryBranch], workspace.root))
        assert.strictEqual(receipt.tip, tip)

        // The writer already holds the base, as a legacy origin does; the staging transport carries only the attempt.
        const writer = yield* bareRepository(scratch, 'writer.git')
        const staging = yield* bareRepository(scratch, 'staging.git')
        yield* jj(['git', 'remote', 'add', 'writer', writer], workspace.root)
        yield* jj(['git', 'remote', 'add', 'staging', staging], workspace.root)
        yield* jj(['git', 'push', '--remote', 'writer', '-b', 'main', '-b', workspace.landing], workspace.root)
        // The worker's whole publication: one staging bookmark on its read-only key, never the landed branch.
        yield* jj(['bookmark', 'create', `staging-${canaryBranch}`, '-r', receipt.tip], workspace.root)
        yield* jj(['git', 'push', '--remote', 'staging', '-b', `staging-${canaryBranch}`], workspace.root)

        // The owner's own repository: nothing from the writer, one fetch of the staging ref, one non-forced push.
        const owner = path.join(scratch, 'owner')
        yield* fs.makeDirectory(owner, { recursive: true })
        yield* git(['init', '--quiet'], owner)
        const imported = yield* guardedImport({ receipt, staging, writer, owner })
        assert.strictEqual(imported.status, 'imported', `the import was refused: ${'why' in imported ? imported.why : ''}`)
        assert.strictEqual(imported.tip, receipt.tip, 'the writer’s ref carries the receipt’s whole SHA')
        assert.strictEqual(yield* git(['--git-dir', writer, 'rev-parse', `refs/heads/${canaryBranch}`], owner), receipt.tip)

        // The base never moves: the receipt's branch is the only new ref on the writer.
        assert.strictEqual(yield* git(['--git-dir', writer, 'rev-parse', 'refs/heads/main'], owner), workspace.base)

        // The same receipt again finds the branch already there: no second push, no later tip.
        const again = yield* guardedImport({ receipt, staging, writer, owner })
        assert.strictEqual(again.status, 'present')
        assert.strictEqual(again.tip, receipt.tip)

        // A writer that disagrees is never overwritten: the operator holds the order instead of exporting a later tip.
        yield* git(['--git-dir', writer, 'update-ref', `refs/heads/${canaryBranch}`, workspace.base], owner)
        const disagreeing = yield* guardedImport({ receipt, staging, writer, owner })
        assert.strictEqual(disagreeing.status, 'refused')
        assert.include('why' in disagreeing ? disagreeing.why : '', 'already has')
        assert.strictEqual(yield* git(['--git-dir', writer, 'rev-parse', `refs/heads/${canaryBranch}`], owner), workspace.base)
      }),
    120_000,
  )
})
