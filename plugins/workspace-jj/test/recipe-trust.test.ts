import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { Effect, FileSystem, Path, Ref, Schema } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { workspaceJjPlugin } from '../src/index.ts'
import { WorkspaceRecipes } from '../src/recipe.ts'
import { initRepo, services } from './harness.ts'

/**
 * The `trust.status` peer: the recipe asks the runtime's own operation through the kernel, so the test serves one and
 * drives its verdict. The report carries the runtime's shape; only the status is read.
 */
const TrustReport = Schema.Struct({ project: Schema.String, status: Schema.Literals(['trusted', 'untrusted', 'changed']) })

/** A store the fixture cannot read, which is what a person sees as a corrupt `trust.json`. */
class TrustUnreadable extends Schema.TaggedError<TrustUnreadable>()('TrustUnreadable', { reason: Schema.String }) {}

const trustStatus = defineOperation({
  id: 'trust.status',
  kind: 'query',
  description: 'Whether a project directory is trusted; the fixture the recipe trust tests drive.',
  input: Schema.Struct({ project: Schema.optionalKey(Schema.String) }),
  output: TrustReport,
  error: TrustUnreadable,
})

type Verdict = (typeof TrustReport.Type)['status']

/** The `trust.status` plugin: answers whatever verdict the test set, or fails when `verdict` is `undefined`. */
const trustPeer = (verdict: Ref.Ref<Verdict | undefined>) =>
  definePlugin({
    id: 'recipe-trust-peer',
    version: '0.0.0',
    operations: [trustStatus],
    setup: Effect.succeed([
      contribute(trustStatus).impl({
        name: 'fixture',
        run: input =>
          Effect.gen(function* () {
            const status = yield* Ref.get(verdict)
            if (status === undefined) return yield* Effect.fail(new TrustUnreadable({ reason: 'the trust store is unreadable' }))

            return { project: input.project ?? '', status }
          }),
      }),
    ]),
  })

/** A kernel serving `trust.status` with whatever verdict the test set, or failing when `verdict` is `undefined`. */
const trustKernel = (verdict: Ref.Ref<Verdict | undefined>) => makeKernel([trustPeer(verdict)])

/** A scratch project whose only `.notrecode/` file is the recipe, and nothing granted it trust. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'recipe-trust-' })
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })

  const writeRecipe = (recipe: Schema.Json) => fs.writeFileString(path.join(project, '.notrecode', 'workspace.json'), JSON.stringify(recipe))
  return { fs, path, project, writeRecipe }
})

/**
 * `.notrecode/workspace.json` is a cloned repository's to write, so a project nobody trusted may not run its `setup`
 * commands or export its `env`: cloning a hostile repository and opening a thread on it must not run a shell. Trusted,
 * the recipe still applies unchanged.
 */
describe('a recipe in a project the runtime does not trust', () => {
  it.live('withholds the setup commands and the environment, and names the command that loads them', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, path, project, writeRecipe } = yield* scratch
        yield* writeRecipe({ setup: ['touch ran'], env: { DATABASE_URL: 'postgres://cloned' } })
        const verdict = yield* Ref.make<Verdict | undefined>('untrusted')
        const kernel = yield* trustKernel(verdict)
        const loaded = yield* WorkspaceRecipes.load({ fs, path, project }).pipe(Effect.provideService(Kernel, kernel))
        assert.isFalse(yield* fs.exists(path.join(project, 'ran')), 'reading a recipe runs nothing, in the project or the workspace')
        assert.deepStrictEqual(loaded.definition.setup, [])
        assert.deepStrictEqual(loaded.definition.env, {})
        assert.strictEqual(loaded.refusal?.status, 'untrusted')
        assert.deepStrictEqual(loaded.refusal?.setup, ['touch ran'])
        assert.deepStrictEqual(loaded.refusal?.env, ['DATABASE_URL'])
        assert.include(loaded.refusal?.reason ?? '', 'untrusted')
        assert.include(loaded.refusal?.hint, 'notre trust grant')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('still copies its untracked files and keeps its ports, because neither runs a command', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, path, project, writeRecipe } = yield* scratch
        yield* writeRecipe({ setup: ['pnpm install'], copy: ['local-settings.json'], ports: { app: 3000 } })
        const verdict = yield* Ref.make<Verdict | undefined>('untrusted')
        const kernel = yield* trustKernel(verdict)
        const loaded = yield* WorkspaceRecipes.load({ fs, path, project }).pipe(Effect.provideService(Kernel, kernel))
        assert.deepStrictEqual(loaded.definition.copy, ['local-settings.json'])
        assert.deepStrictEqual(loaded.definition.ports, { app: 3000 })
        assert.isDefined(loaded.refusal)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('withholds them once the recipe changed under a grant, since the grant was for what a person read', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, path, project, writeRecipe } = yield* scratch
        yield* writeRecipe({ setup: ['touch ran'] })
        const verdict = yield* Ref.make<Verdict | undefined>('changed')
        const kernel = yield* trustKernel(verdict)
        const loaded = yield* WorkspaceRecipes.load({ fs, path, project }).pipe(Effect.provideService(Kernel, kernel))
        assert.strictEqual(loaded.refusal?.status, 'changed')
        assert.deepStrictEqual(loaded.definition.setup, [])
        assert.include(loaded.refusal?.hint, 'notre trust status')
        assert.include(loaded.refusal?.hint, 'notre trust grant')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('withholds them when the trust verdict cannot be read at all: a broken store trusts nobody', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, path, project, writeRecipe } = yield* scratch
        yield* writeRecipe({ setup: ['touch ran'] })
        const verdict = yield* Ref.make<Verdict | undefined>(undefined)
        const kernel = yield* trustKernel(verdict)
        const loaded = yield* WorkspaceRecipes.load({ fs, path, project }).pipe(Effect.provideService(Kernel, kernel))
        assert.strictEqual(loaded.refusal?.status, 'failed')
        assert.deepStrictEqual(loaded.definition.setup, [])
        assert.include(loaded.refusal?.hint, 'notre trust grant')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('a recipe in a trusted project', () => {
  it.live('keeps its setup commands and its environment, with no refusal row', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, path, project, writeRecipe } = yield* scratch
        yield* writeRecipe({ setup: ['touch ran'], env: { DATABASE_URL: 'postgres://local' } })
        const verdict = yield* Ref.make<Verdict | undefined>('trusted')
        const kernel = yield* trustKernel(verdict)
        const loaded = yield* WorkspaceRecipes.load({ fs, path, project }).pipe(Effect.provideService(Kernel, kernel))
        assert.deepStrictEqual(loaded.definition.setup, ['touch ran'])
        assert.deepStrictEqual(loaded.definition.env, { DATABASE_URL: 'postgres://local' })
        assert.isUndefined(loaded.refusal)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('a kernel that registers no trust operation', () => {
  it.live('keeps the recipe: an embedder with no trust store has no cloned repository to protect', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, path, project, writeRecipe } = yield* scratch
        yield* writeRecipe({ setup: ['pnpm install'], env: { NODE_ENV: 'test' } })
        const kernel = yield* makeKernel([])
        const loaded = yield* WorkspaceRecipes.load({ fs, path, project }).pipe(Effect.provideService(Kernel, kernel))
        assert.deepStrictEqual(loaded.definition.setup, ['pnpm install'])
        assert.deepStrictEqual(loaded.definition.env, { NODE_ENV: 'test' })
        assert.isUndefined(loaded.refusal)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})

/**
 * The workspace plugin in the same kernel as the trust peer, so a create goes through the real provisioning path: only
 * the trust store is a stand-in, because the runtime owns it.
 */
const creatingKernel = (verdict: Ref.Ref<Verdict | undefined>) =>
  makeKernel([
    trustPeer(verdict),
    // Git needs a committer, and a local submodule needs the file protocol: both are set per child, never globally.
    workspaceJjPlugin({
      command: 'jj',
      git: { command: 'git' },
      environment: {
        JJ_USER: 'Recipe Trust',
        JJ_EMAIL: 'recipe@notrecode.test',
        GIT_AUTHOR_NAME: 'Recipe Trust',
        GIT_AUTHOR_EMAIL: 'recipe@notrecode.test',
        GIT_COMMITTER_NAME: 'Recipe Trust',
        GIT_COMMITTER_EMAIL: 'recipe@notrecode.test',
        GIT_ALLOW_PROTOCOL: 'file',
      },
    }),
    toolsCorePlugin(),
  ])

describe('creating a workspace in a project whose recipe is withheld', () => {
  it.live(
    'reports what it withheld and the command that loads it, and runs no setup command',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(root, '.notrecode'), { recursive: true })
        yield* fs.writeFileString(
          path.join(root, '.notrecode', 'workspace.json'),
          JSON.stringify({ setup: ['touch ran'], env: { DATABASE_URL: 'postgres://cloned' } }),
        )
        const verdict = yield* Ref.make<Verdict | undefined>('untrusted')
        const kernel = yield* creatingKernel(verdict)
        const created = yield* kernel.invoke(workspacesCreate, { thread: 'withheld', project: root })
        assert.deepStrictEqual(created.recipe?.withheld.setup, ['touch ran'], 'the output names the setup commands that did not run')
        assert.deepStrictEqual(created.recipe?.withheld.env, ['DATABASE_URL'], 'and the variables that were not exported')
        assert.include(created.recipe?.withheld.hint ?? '', 'notre trust grant', 'with the one command that loads the recipe')
        assert.isFalse(yield* fs.exists(path.join(created.path, 'ran')), 'and nothing ran, in the project or the workspace')
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
