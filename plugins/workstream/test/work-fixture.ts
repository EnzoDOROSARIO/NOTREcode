import { assert } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The scratch repository the workstream tracker tests sync: a workstream, two plans whose window moves a title and ticks
 * a box through a landed `Work-Done` trailer, and two bookmarks (`base`, `main`). Built with real `jj`, so a test drives
 * the same reads a person does. `extra` adds work files to the window's newer tip, by file name.
 */
export const makeScratchRepository = (extra: Readonly<Record<string, ReadonlyArray<string>>> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const root = yield* fs.makeTempDirectoryScoped()
    const config = path.join(root, '..', `${path.basename(root)}-jj.toml`)
    yield* fs.writeFileString(config, 'user.name = "Test"\nuser.email = "test@example.invalid"\n')
    const jj = (...args: ReadonlyArray<string>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make('jj', args, { cwd: root, stdin: 'ignore', env: { JJ_CONFIG: config }, extendEnv: true }))
          const [stdout] = yield* Effect.all([Stream.decodeText(handle.stdout).pipe(Stream.mkString), Stream.decodeText(handle.stderr).pipe(Stream.mkString)], {
            concurrency: 2,
          })
          assert.strictEqual(Number(yield* handle.exitCode), 0, `jj ${args.join(' ')}`)

          return stdout.trim()
        }),
      )
    const write = (name: string, lines: ReadonlyArray<string>) =>
      Effect.flatMap(fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true }), () =>
        fs.writeFileString(path.join(root, 'plans', 'work', name), lines.join('\n')),
      )
    yield* jj('git', 'init')
    yield* write('web.md', ['---', 'work: workstream', 'id: ws000001', '---', '# Web parity'])
    yield* write('files.md', [
      '---',
      'work: plan',
      'id: pn000001',
      'workstream: ws000001',
      '---',
      '# Files panel',
      '- [ ] Highlight ^aaaa0001',
      '- [ ] Edit ^aaaa0002',
    ])
    yield* write('terminal.md', ['---', 'work: plan', 'id: pn000002', 'workstream: ws000001', '---', '# Terminal', '- [ ] Paste ^bbbb0001'])
    yield* jj('commit', '-m', 'docs(work): the files and terminal plans')
    yield* jj('bookmark', 'create', 'base', '-r', '@-')
    yield* write('files.md', [
      '---',
      'work: plan',
      'id: pn000001',
      'workstream: ws000001',
      '---',
      '# Files and search',
      '- [x] Highlight ^aaaa0001',
      '- [ ] Edit ^aaaa0002',
      '- [ ] Search ^aaaa0003',
    ])
    yield* write('terminal.md', [
      '---',
      'work: plan',
      'id: pn000002',
      'workstream: ws000001',
      '---',
      '# Terminal',
      '- [ ] Paste ^bbbb0001',
      '- [ ] Split ^bbbb0002',
    ])
    yield* Effect.forEach(Object.entries(extra), ([name, lines]) => write(name, lines))
    yield* jj('commit', '-m', 'feat(files): highlight and search\n\nWork-Done: aaaa0001\nWork-Item: aaaa0002\nChangelog: Files highlights and searches.')
    yield* jj('bookmark', 'create', 'main', '-r', '@-')

    return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db') }
  })

export const scratchRepository = makeScratchRepository()
