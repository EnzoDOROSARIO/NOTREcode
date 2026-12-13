import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { AgentWorkspaces } from '../agent-workspace.ts'

/**
 * Real jj repositories in a scratch directory, with their own jj config (`JJ_CONFIG`) so the user's settings (default
 * descriptions, colocation, signing) cannot change the outcome. Each test spawns a dozen jj processes and, in the first,
 * the native compiler twice: 30 s leaves room on a loaded machine; a healthy run takes 1–3 s.
 */
const timeout = 30_000

const exec = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const [exitCode, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.all))], { concurrency: 'unbounded' })

      return { exitCode: Number(exitCode), output }
    }),
  )

/**
 * A jj repository with a small strict TypeScript project at `<scratch>/repo`, its `@` an empty child of the trunk
 * commit. With `remote`, a second jj repository is added as the `origin` remote and fetched, so the trunk commit is the
 * fake remote bookmark `main@origin`; without it the repository has no remote and `trunk()` falls back to the root.
 */
const scratchRepository = (options: { readonly remote: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const scratch = yield* fs.makeTempDirectoryScoped()
    const repo = path.join(scratch, 'repo')
    const configFile = path.join(scratch, 'jj.toml')
    yield* fs.writeFileString(configFile, '[user]\nname = "Agent Workspace Test"\nemail = "agent-workspace@example.invalid"\n')
    const env = { JJ_CONFIG: configFile }
    const jjAt = (cwd: string, args: ReadonlyArray<string>) =>
      Effect.flatMap(exec({ command: 'jj', args: ['--no-pager', '--color', 'never', ...args], cwd, env }), result =>
        result.exitCode === 0 ? Effect.succeed(result.output) : Effect.die(new Error(`jj ${args.join(' ')}: ${result.output}`)),
      )
    const writeProject = (directory: string) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.join(directory, 'src'))
        yield* fs.writeFileString(
          path.join(directory, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: { strict: true, noEmit: true, target: 'es2022', module: 'preserve', allowImportingTsExtensions: true, types: [] },
            include: ['src'],
          }),
        )
        yield* fs.writeFileString(path.join(directory, 'src/value.ts'), 'export const value: number = 1\n')
        yield* fs.writeFileString(path.join(directory, 'src/main.ts'), "import { value } from './value.ts'\nexport const doubled: number = value * 2\n")
      })
    if (options.remote) {
      const origin = path.join(scratch, 'origin')
      yield* jjAt(scratch, ['git', 'init', origin])
      yield* writeProject(origin)
      yield* jjAt(origin, ['describe', '-m', 'base'])
      yield* jjAt(origin, ['bookmark', 'create', 'main'])
      yield* jjAt(origin, ['new'])
      yield* jjAt(scratch, ['git', 'init', repo])
      yield* jjAt(repo, ['git', 'remote', 'add', 'origin', origin])
      yield* jjAt(repo, ['git', 'fetch'])
      yield* jjAt(repo, ['new', 'main@origin'])
    } else {
      yield* jjAt(scratch, ['git', 'init', repo])
      yield* writeProject(repo)
      yield* jjAt(repo, ['describe', '-m', 'base'])
      yield* jjAt(repo, ['new'])
    }

    const jj = (args: ReadonlyArray<string>, cwd = repo) => jjAt(cwd, args)
    return { scratch, repo, env, jj, context: { cwd: repo, env } }
  })

const typecheck = (directory: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const root = yield* path.fromFileUrl(new URL('../../..', import.meta.url))
    return yield* exec({
      command: path.join(root, 'node_modules/.bin/tsrs'),
      args: ['--noEmit', '-p', path.join(directory, 'tsconfig.json')],
      cwd: directory,
      env: {},
    })
  })

describe('agent workspaces', () => {
  it.effect(
    'creates a real jj workspace beside the repository, on the base revision, that typechecks',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* scratchRepository({ remote: true })
        const created = yield* AgentWorkspaces.create({ context: repository.context, name: 'alpha', install: false })
        assert.strictEqual(created.root, path.join(path.dirname(yield* fs.realPath(repository.repo)), 'agent-alpha'))
        assert.strictEqual(created.base.description, 'base')
        assert.match(yield* repository.jj(['workspace', 'list']), /^agent-alpha: /m)
        assert.strictEqual(yield* fs.readFileString(path.join(created.root, 'src/value.ts')), 'export const value: number = 1\n')
        const clean = yield* typecheck(created.root)
        assert.strictEqual(clean.exitCode, 0, clean.output)
        // The check above can fail: the same compiler run rejects a type error in that workspace.
        yield* fs.writeFileString(path.join(created.root, 'src/value.ts'), "export const value: number = 'one'\n")
        assert.notStrictEqual((yield* typecheck(created.root)).exitCode, 0)
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'the executor brief fetches main and creates a workspace without moving the source working copy',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* scratchRepository({ remote: true })
        const origin = path.join(repository.scratch, 'origin')
        const sourceFile = path.join(repository.repo, 'src/value.ts')
        yield* fs.writeFileString(path.join(origin, 'src/value.ts'), 'export const value = 2\n')
        yield* repository.jj(['describe', '-m', 'new main'], origin)
        yield* repository.jj(['bookmark', 'set', 'main', '-r', '@'], origin)
        const setup = path.join(repository.scratch, 'setup')
        yield* repository.jj(['workspace', 'add', '--name', 'setup', '--revision', 'main@origin', setup])
        yield* fs.writeFileString(sourceFile, 'export const value = 9\n')
        const commit = (cwd: string, revision: string) => repository.jj(['--ignore-working-copy', 'log', '-r', revision, '--no-graph', '-T', 'commit_id'], cwd)
        const before = yield* commit(repository.repo, '@')
        const setupBefore = yield* commit(setup, '@')
        const docs = path.resolve(import.meta.dirname, '../../../.agents/skills/plan-and-delegate/references/executor-brief.md')
        const recipe =
          /^```sh\n(jj -R <repo> git fetch)\n(jj -R <repo> workspace add --name <agent> --revision main@origin <repo-parent>\/agent-<agent>)\n```$/mu.exec(
            yield* fs.readFileString(docs),
          )
        if (recipe === null) return yield* Effect.die(new Error('The executor brief must provide the two safe workspace creation commands.'))
        const created = path.join(repository.scratch, 'agent-alpha')
        for (const command of recipe.slice(1)) {
          yield* repository.jj(
            command
              .split(' ')
              .slice(1)
              .map(arg => arg.replaceAll('<repo>', setup).replaceAll('<repo-parent>', repository.scratch).replaceAll('<agent>', 'alpha')),
            repository.scratch,
          )
          assert.strictEqual(yield* commit(repository.repo, '@'), before, command)
          assert.strictEqual(yield* commit(setup, '@'), setupBefore, command)
        }
        assert.strictEqual(yield* fs.readFileString(sourceFile), 'export const value = 9\n')
        assert.strictEqual(yield* commit(created, '@-'), yield* commit(origin, 'main'))
        assert.strictEqual(yield* fs.readFileString(path.join(created, 'src/value.ts')), 'export const value = 2\n')
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'two agents are isolated: an edit in one leaves the other’s files and @ untouched',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* scratchRepository({ remote: true })
        const alpha = yield* AgentWorkspaces.create({ context: repository.context, name: 'alpha', install: false })
        const beta = yield* AgentWorkspaces.create({ context: repository.context, name: 'beta', install: false })
        yield* fs.writeFileString(path.join(alpha.root, 'src/value.ts'), 'export const value: number = 2\n')
        const workspaces = yield* AgentWorkspaces.list(repository.context)
        assert.deepStrictEqual(
          workspaces.map(workspace => [workspace.name, workspace.held.length]),
          [
            ['agent-alpha', 1],
            ['agent-beta', 0],
          ],
        )
        assert.strictEqual(yield* fs.readFileString(path.join(beta.root, 'src/value.ts')), 'export const value: number = 1\n')
        assert.strictEqual(yield* fs.readFileString(path.join(repository.repo, 'src/value.ts')), 'export const value: number = 1\n')
        assert.strictEqual((yield* repository.jj(['diff', '--summary'], beta.root)).trim(), '')
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    '--remove refuses a workspace with an uncommitted change and names it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* scratchRepository({ remote: true })
        const alpha = yield* AgentWorkspaces.create({ context: repository.context, name: 'alpha', install: false })
        yield* fs.writeFileString(path.join(alpha.root, 'notes.md'), 'unsaved work\n')
        const [held] = (yield* AgentWorkspaces.list(repository.context))[0]?.held ?? []
        assert.isTrue(held?.workingCopy)
        const exit = yield* Effect.exit(AgentWorkspaces.remove({ context: repository.context, name: 'alpha' }))
        assert.isTrue(Exit.isFailure(exit))
        assert.include(String(Exit.isFailure(exit) ? exit.cause : ''), `${held?.changeId} (no description) [uncommitted, in @]`)
        assert.isTrue(yield* fs.exists(path.join(alpha.root, 'notes.md')))
        assert.match(yield* repository.jj(['workspace', 'list']), /^agent-alpha: /m)
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    '--remove refuses a committed change no bookmark keeps, then removes once it landed on one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* scratchRepository({ remote: true })
        const alpha = yield* AgentWorkspaces.create({ context: repository.context, name: 'alpha', install: false })
        yield* fs.writeFileString(path.join(alpha.root, 'feature.ts'), 'export const feature = true\n')
        yield* repository.jj(['commit', '-m', 'feat: alpha work'], alpha.root)
        const refused = yield* Effect.exit(AgentWorkspaces.remove({ context: repository.context, name: 'alpha' }))
        assert.isTrue(Exit.isFailure(refused))
        assert.include(String(Exit.isFailure(refused) ? refused.cause : ''), 'feat: alpha work [not on any bookmark]')
        assert.isTrue(yield* fs.exists(alpha.root))
        yield* repository.jj(['bookmark', 'set', 'landed', '-r', 'agent-alpha@-'])
        const removed = yield* AgentWorkspaces.remove({ context: repository.context, name: 'alpha' })
        assert.isTrue(removed.deleted)
        assert.isFalse(yield* fs.exists(alpha.root))
        assert.notMatch(yield* repository.jj(['workspace', 'list']), /agent-alpha/)
        assert.match(yield* repository.jj(['log', '--no-graph', '-r', 'landed', '-T', 'description']), /feat: alpha work/)
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'starts from main@origin, not the side commit the caller is working on, and --base overrides',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* scratchRepository({ remote: true })
        const trunk = (yield* repository.jj(['log', '--no-graph', '-r', 'main@origin', '-T', 'change_id.short(12)'])).trim()
        yield* fs.writeFileString(path.join(repository.repo, 'src/side.ts'), 'export const side = true\n')
        yield* repository.jj(['commit', '-m', 'local side work'])
        const side = (yield* repository.jj(['log', '--no-graph', '-r', '@-', '-T', 'change_id.short(12)'])).trim()
        const alpha = yield* AgentWorkspaces.create({ context: repository.context, name: 'alpha', install: false })
        assert.strictEqual(alpha.base.description, 'base')
        assert.strictEqual(alpha.base.changeId, trunk)
        assert.isFalse(yield* fs.exists(path.join(alpha.root, 'src/side.ts')))
        assert.strictEqual(yield* fs.readFileString(path.join(alpha.root, 'src/value.ts')), 'export const value: number = 1\n')
        const beta = yield* AgentWorkspaces.create({ context: repository.context, name: 'beta', install: false, base: side })
        assert.strictEqual(beta.base.changeId, side)
        assert.strictEqual(beta.base.description, 'local side work')
        assert.isTrue(yield* fs.exists(path.join(beta.root, 'src/side.ts')))
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'falls back to trunk() when the repository has no main@origin bookmark',
    () =>
      Effect.gen(function* () {
        const repository = yield* scratchRepository({ remote: false })
        const root = (yield* repository.jj(['log', '--no-graph', '-r', 'trunk()', '-T', 'commit_id.short(12)'])).trim()
        assert.strictEqual(root, '000000000000')
        const alpha = yield* AgentWorkspaces.create({ context: repository.context, name: 'alpha', install: false })
        assert.strictEqual(alpha.base.changeId, 'zzzzzzzzzzzz')
        assert.strictEqual(alpha.base.commitId, root)
        assert.strictEqual(alpha.base.description, '')
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'rejects a name that is not a plain slug before touching jj',
    () =>
      Effect.gen(function* () {
        const repository = yield* scratchRepository({ remote: true })
        const exit = yield* Effect.exit(AgentWorkspaces.create({ context: repository.context, name: '../escape', install: false }))
        assert.isTrue(Exit.isFailure(exit))
        assert.notMatch(yield* repository.jj(['workspace', 'list']), /escape/)
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )
})
