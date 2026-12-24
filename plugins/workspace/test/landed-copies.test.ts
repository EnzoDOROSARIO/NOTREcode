import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeJj } from '../src/jj.ts'
import { type LandedCopyCandidate, makeLandedCopies } from '../src/landed-copies.ts'

/**
 * The landed-copy rule on real jj repositories: a same-title copy on the base is landed when its change matches the
 * candidate on every source path the candidate touched. Regenerated/derived paths and paths only the copy changed are
 * ignored; a generated-only candidate needs the whole change to match; a different edit on a source path stays to land.
 */
const timeout = 90_000

const scratch = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-landed-copies-' })
    const jj = yield* makeJj({
      environment: { JJ_CONFIG: '/dev/null', JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' },
    })
    const write = (file: string, text: string) =>
      Effect.gen(function* () {
        const full = path.join(root, file)
        yield* fs.makeDirectory(path.dirname(full), { recursive: true })
        yield* fs.writeFileString(full, text)
      })
    yield* jj.text(['git', 'init'], { cwd: root })
    yield* write('src/app.ts', 'const app = 1\n')
    yield* write('VISION.md', 'vision one\n')
    yield* write('docs/reference/commands.md', 'generated one\n')
    yield* write('apps/web/src/bundle-size.ts', 'export const webBudgets = { entryGzipBytes: 100, initialGzipBytes: 200 } as const\n')
    yield* write('apps/web/artifacts/capture-stamps/panel.app.txt', 'stamp one\n')
    yield* jj.text(['describe', '-m', 'base'], { cwd: root })
    yield* jj.text(['bookmark', 'create', 'main', '-r', '@'], { cwd: root })
    yield* jj.text(['new'], { cwd: root })
    const commitIdOf = (revset: string) => Effect.map(jj.text(['log', '--no-graph', '-r', revset, '-T', 'commit_id'], { cwd: root }), output => output.trim())
    const landed = (candidates: ReadonlyArray<{ readonly commitId: string; readonly subject: string }>) =>
      makeLandedCopies(jj)({ cwd: root, base: 'main', candidates })

    return { root, jj, write, commitIdOf, landed }
  })

// Concurrent: each case waits on the `jj` processes of a repository of its own.
describe.concurrent('landed copies', () => {
  it.live(
    'the 63-chain shape: copies that folded regenerated paths and copy-only edits all hide',
    () =>
      Effect.gen(function* () {
        const { root, jj, write, commitIdOf, landed } = yield* scratch()
        const candidates: Array<{ readonly commitId: string; readonly subject: string }> = []
        // Six, because the rule compares four candidates at a time.
        for (let index = 0; index < 6; index += 1) {
          const subject = `feat: app change ${String(index)}`
          const source = `const app = ${String(index + 2)}\n`
          yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
          yield* write('src/app.ts', source)
          candidates.push({ commitId: yield* commitIdOf('@'), subject })
          yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
          yield* write('src/app.ts', source)
          yield* write('docs/reference/commands.md', `generated copy ${String(index)}\n`)
          yield* write('apps/web/src/bundle-size.ts', `export const webBudgets = { entryGzipBytes: 100, initialGzipBytes: ${String(200 + index)} } as const\n`)
          yield* write('apps/web/artifacts/capture-stamps/panel.app.txt', `stamp copy ${String(index)}\n`)
          yield* write('VISION.md', `vision one\ncopy-only line ${String(index)}\n`)
          yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
        }
        yield* jj.text(['new', 'main'], { cwd: root })

        const copies = yield* landed(candidates)
        assert.sameMembers(
          [...copies],
          candidates.map(candidate => candidate.commitId),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a different edit on a candidate source path stays visible',
    () =>
      Effect.gen(function* () {
        const { root, jj, write, commitIdOf, landed } = yield* scratch()
        yield* jj.text(['new', 'main', '-m', 'feat: app change'], { cwd: root })
        yield* write('src/app.ts', 'const app = 2\n')
        const candidate = yield* commitIdOf('@')
        yield* jj.text(['new', 'main', '-m', 'feat: app change'], { cwd: root })
        yield* write('src/app.ts', 'const app = 3\n')
        yield* write('docs/reference/commands.md', 'generated different copy\n')
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
        yield* jj.text(['new', 'main'], { cwd: root })

        const copies = yield* landed([{ commitId: candidate, subject: 'feat: app change' }])
        assert.deepStrictEqual([...copies], [])
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a generated-only candidate requires the whole change to match, so a different regenerated output stays pending',
    () =>
      Effect.gen(function* () {
        const { root, jj, write, commitIdOf, landed } = yield* scratch()
        yield* jj.text(['new', 'main', '-m', 'chore: regenerate commands'], { cwd: root })
        yield* write('docs/reference/commands.md', 'generated candidate\n')
        const candidate = yield* commitIdOf('@')
        yield* jj.text(['new', 'main', '-m', 'chore: regenerate commands'], { cwd: root })
        yield* write('docs/reference/commands.md', 'generated other copy\n')
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
        yield* jj.text(['new', 'main'], { cwd: root })

        const copies = yield* landed([{ commitId: candidate, subject: 'chore: regenerate commands' }])
        assert.deepStrictEqual([...copies], [])
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a generated-only candidate whose whole change matches is still landed',
    () =>
      Effect.gen(function* () {
        const { root, jj, write, commitIdOf, landed } = yield* scratch()
        yield* jj.text(['new', 'main', '-m', 'chore: regenerate commands'], { cwd: root })
        yield* write('docs/reference/commands.md', 'generated same\n')
        const candidate = yield* commitIdOf('@')
        yield* jj.text(['new', 'main', '-m', 'chore: regenerate commands'], { cwd: root })
        yield* write('docs/reference/commands.md', 'generated same\n')
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
        yield* jj.text(['new', 'main'], { cwd: root })

        const copies = yield* landed([{ commitId: candidate, subject: 'chore: regenerate commands' }])
        assert.deepStrictEqual([...copies], [candidate])
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'one reader kept across calls asks jj only for what is new, and reads a rewritten commit again',
    () =>
      Effect.gen(function* () {
        const { root, jj, write, commitIdOf } = yield* scratch()
        const asked: Array<string> = []
        const reader = makeLandedCopies({
          ...jj,
          text: (args, options) => Effect.suspend(() => (asked.push(args.join(' ')), jj.text(args, options))),
        })
        const landed = (candidates: ReadonlyArray<LandedCopyCandidate>) => reader({ cwd: root, base: 'main', candidates })
        const subject = 'feat: app change'
        yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
        yield* write('src/app.ts', 'const app = 2\n')
        const before = { commitId: yield* commitIdOf('@'), subject }
        const change = yield* jj.changeId('@', { cwd: root })
        yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
        yield* write('src/app.ts', 'const app = 2\n')
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })

        assert.deepStrictEqual([...(yield* landed([before]))], [before.commitId])
        asked.length = 0
        assert.deepStrictEqual([...(yield* landed([before]))], [before.commitId])
        assert.strictEqual(asked.length, 1, 'a second read only asks where the base is')

        yield* jj.text(['edit', change], { cwd: root })
        yield* write('src/app.ts', 'const app = 3\n')
        const after = { commitId: yield* commitIdOf('@'), subject }
        assert.strictEqual(yield* jj.changeId('@', { cwd: root }), change)
        assert.notStrictEqual(after.commitId, before.commitId)
        assert.deepStrictEqual([...(yield* landed([after]))], [], 'the rewritten commit holds another change')
        assert.deepStrictEqual([...(yield* landed([before]))], [before.commitId])
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'the kept results have a limit: past it the oldest commits are read again',
    () =>
      Effect.gen(function* () {
        const { root, jj, write, commitIdOf } = yield* scratch()
        const fileReads: Array<string> = []
        const reader = makeLandedCopies(
          {
            ...jj,
            text: (args, options) =>
              Effect.suspend(() => {
                if (args.some(arg => arg.includes('self.diff()'))) fileReads.push(args.join(' '))
                return jj.text(args, options)
              }),
          },
          undefined,
          2,
        )
        const candidates: Array<LandedCopyCandidate> = []
        for (const name of ['one', 'two']) {
          const subject = `feat: ${name}`
          yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
          yield* write(`src/${name}.ts`, name)
          candidates.push({ commitId: yield* commitIdOf('@'), subject })
          yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
          yield* write(`src/${name}.ts`, name)
          yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
        }
        // A candidate and its copy fill the two places, so each other title pushes the last one out.
        const readsFor = (candidate: LandedCopyCandidate | undefined) =>
          Effect.gen(function* () {
            if (candidate === undefined) return assert.fail('no candidate')
            fileReads.length = 0
            assert.deepStrictEqual([...(yield* reader({ cwd: root, base: 'main', candidates: [candidate] }))], [candidate.commitId])

            return fileReads.length
          })
        const [one, two] = candidates
        assert.deepStrictEqual([yield* readsFor(one), yield* readsFor(one), yield* readsFor(two), yield* readsFor(one)], [1, 0, 1, 1])
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a copy is found when the changed files of the listed commits are more than 64 KB of output',
    () =>
      Effect.gen(function* () {
        const { root, jj, write, commitIdOf, landed } = yield* scratch()
        // The copy also changed other files, so only the file list tells that both made the same change.
        const subject = 'feat: many files'
        const files = Array.from({ length: 1_000 }, (_, index) => `src/many/file-with-a-long-name-${String(index)}.ts`)
        const change = Effect.forEach(files, file => write(file, file), { concurrency: 16, discard: true })
        yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
        yield* change
        const candidate = { commitId: yield* commitIdOf('@'), subject }
        yield* jj.text(['new', 'main', '-m', subject], { cwd: root })
        yield* change
        yield* write('src/only-in-the-copy.ts', 'more\n')
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })

        assert.deepStrictEqual([...(yield* landed([candidate]))], [candidate.commitId])
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )
})
