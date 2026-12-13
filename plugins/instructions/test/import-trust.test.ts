import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Ref, Schema } from 'effect'
import { type InstructionEntry, instructionsList, instructionsResolve } from '../src/contracts.ts'
import { type InstructionsOptions, instructionsPlugin } from '../src/plugin.ts'
import { platform, tree } from './fixtures.ts'

/** A trust store the fixture cannot read, which is what a person sees as a corrupt `trust.json`. */
class TrustUnreadable extends Schema.TaggedError<TrustUnreadable>()('TrustUnreadable', { reason: Schema.String }) {}

/**
 * The `trust.status` peer: external imports under `externalImports: 'trusted'` ask the runtime's own trust floor, so the
 * test serves one and drives its verdict the way `packages/runtime/src/trust.ts` reports it. Only the status is read.
 */
const TrustReport = Schema.Struct({ project: Schema.String, status: Schema.Literals(['trusted', 'untrusted', 'changed']) })

const trustStatus = defineOperation({
  id: 'trust.status',
  kind: 'query',
  description: 'Whether a project directory is trusted; the fixture the instructions import-trust tests drive.',
  input: Schema.Struct({ project: Schema.optionalKey(Schema.String) }),
  output: TrustReport,
  error: TrustUnreadable,
})

type Verdict = (typeof TrustReport.Type)['status']

/**
 * A kernel with the instructions plugin and a `trust.status` that answers `verdict`, counting the questions it was asked
 * so a test can prove the trust floor costs nothing until an import actually leaves the workspace. `undefined` is a
 * trust store the runtime cannot read.
 */
const instance = (options: InstructionsOptions, verdict: Verdict | undefined) =>
  Effect.gen(function* () {
    const asked = yield* Ref.make(0)
    const peer = definePlugin({
      id: 'import-trust-peer',
      version: '0.0.0',
      operations: [trustStatus],
      setup: Effect.succeed([
        contribute(trustStatus).impl({
          name: 'fixture',
          run: input =>
            Effect.gen(function* () {
              yield* Ref.update(asked, count => count + 1)
              if (verdict === undefined) return yield* Effect.fail(new TrustUnreadable({ reason: 'the trust store is unreadable' }))

              return { project: input.project ?? '', status: verdict }
            }),
        }),
      ]),
    })
    const kernel = yield* makeKernel([instructionsPlugin({ home: '/nonexistent-home', ...options }), peer])

    return {
      asked: Ref.get(asked),
      resolve: (cwd: string) => kernel.invoke(instructionsResolve, { cwd }),
      list: (cwd: string) => kernel.invoke(instructionsList, { cwd }),
    }
  })

/** A project at `repo/`, and the file one directory above it that its `AGENTS.md` imports. */
const project = {
  'outside.md': 'outside',
  'repo/.git/HEAD': '',
  'repo/AGENTS.md': 'project @../outside.md',
}

const setup = Effect.gen(function* () {
  const root = yield* tree(project)

  return { root, repo: `${root}/repo` }
})

const statuses = (listed: { readonly entries: ReadonlyArray<InstructionEntry> }) => listed.entries.map(entry => entry.status._tag)

/** The `Skipped` row for `path`, which the assertions below read the problem and the recovery from. */
const skippedRow = (listed: { readonly entries: ReadonlyArray<InstructionEntry> }, path: string) => {
  const row = listed.entries.find(entry => entry.path === path)
  assert.strictEqual(row?.status._tag, 'Skipped', `${path} is not skipped: ${JSON.stringify(row?.status)}`)
  const status = row?.status
  if (status?._tag !== 'Skipped') throw new Error(`unreachable: ${path} is not skipped`)
  return status
}

/**
 * `externalImports: 'trusted'` puts an import that leaves the workspace behind the runtime's project-trust floor: a
 * cloned repository's `AGENTS.md` cannot pull in a file from outside it just because a turn read it, while a human who
 * ran `notre trust grant` sees the document load. The default stays 'deny': trust is opt-in, like the recipe's setup.
 */
describe('external imports under project trust', () => {
  it.effect('skips an outside import in a project the runtime does not trust, naming the command that loads it', () =>
    Effect.gen(function* () {
      const { root, repo } = yield* setup
      const service = yield* instance({ externalImports: 'trusted' }, 'untrusted')
      const listed = yield* service.list(repo)
      assert.deepStrictEqual(statuses(listed), ['Loaded', 'Skipped'])
      const status = skippedRow(listed, `${root}/outside.md`)
      assert.include(status.problem, 'does not trust')
      assert.include(status.recovery, 'notre trust grant')
      assert.strictEqual(yield* service.asked, 1, 'the verdict is read once per discovery, not once per import')
      assert.deepStrictEqual(
        (yield* service.resolve(repo)).documents.map(document => document.content),
        ['project @../outside.md'],
      )
      assert.strictEqual(yield* service.asked, 2, 'a second discovery asks again: a grant in between applies at once')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('loads the outside import once the project is trusted, asking the runtime once', () =>
    Effect.gen(function* () {
      const { root, repo } = yield* setup
      const service = yield* instance({ externalImports: 'trusted' }, 'trusted')
      assert.deepStrictEqual(
        (yield* service.resolve(repo)).documents.map(document => [document.path.slice(root.length + 1), document.content]),
        [
          ['repo/AGENTS.md', 'project @../outside.md'],
          ['outside.md', 'outside'],
        ],
      )
      assert.deepStrictEqual(statuses(yield* service.list(repo)), ['Loaded', 'Loaded'])
      assert.strictEqual(yield* service.asked, 2, 'one verdict per call, not per import')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('skips it when the project changed since it was trusted, or the trust store cannot be read', () =>
    Effect.gen(function* () {
      const { root, repo } = yield* setup
      for (const verdict of ['changed', undefined] as const) {
        const service = yield* instance({ externalImports: 'trusted' }, verdict)
        const listed = yield* service.list(repo)
        assert.deepStrictEqual(statuses(listed), ['Loaded', 'Skipped'], `${verdict} must not load the import`)
        assert.include(skippedRow(listed, `${root}/outside.md`).recovery, 'notre trust grant')
      }
    }).pipe(Effect.provide(platform)),
  )

  it.effect('leaves global documents alone: they are the user own, trusted project or not', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/.config/notrecode/AGENTS.md': 'global @~/notes.md',
        'home/notes.md': 'notes',
        'repo/.git/HEAD': '',
      })
      const service = yield* instance({ externalImports: 'trusted', globalRoots: ['~/.config/notrecode'], home: `${root}/home` }, 'untrusted')
      assert.deepStrictEqual(
        (yield* service.resolve(`${root}/repo`)).documents.map(document => document.content),
        ['global @~/notes.md', 'notes'],
      )
      assert.deepStrictEqual(statuses(yield* service.list(`${root}/repo`)), ['Loaded', 'Loaded'])
      assert.strictEqual(yield* service.asked, 0, 'a global import is not an external import')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('asks the runtime nothing when no import leaves the workspace', () =>
    Effect.gen(function* () {
      const root = yield* tree({ 'repo/.git/HEAD': '', 'repo/AGENTS.md': 'plain', 'repo/docs/AGENTS.md': 'doc' })
      const service = yield* instance({ externalImports: 'trusted' }, 'untrusted')
      assert.deepStrictEqual(
        (yield* service.resolve(`${root}/repo/docs`)).documents.map(document => document.content),
        ['plain', 'doc'],
      )
      assert.strictEqual(yield* service.asked, 0, 'the fast path stays fast: no trust query without an outside import')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('keeps the default deny: without the option a trusted project still does not load it', () =>
    Effect.gen(function* () {
      const { root, repo } = yield* setup
      const service = yield* instance({}, 'trusted')
      const listed = yield* service.list(repo)
      assert.deepStrictEqual(statuses(listed), ['Loaded', 'Skipped'])
      assert.include(skippedRow(listed, `${root}/outside.md`).recovery, "externalImports: 'allow'")
      assert.strictEqual(yield* service.asked, 0)
    }).pipe(Effect.provide(platform)),
  )
})
