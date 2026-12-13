import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `map --fix` on a real jj conflict, in a scratch repository: the proof chunk D of plans/work/deterministic.md asks
 * for. Two stacks each edit the feature map — one adds an operation to a row, the other adds a namespace — jj reports
 * the merge as conflicted, and the tool writes the table back from the registry instead of anyone picking a side.
 * `jj` writes its 0.46 `diff` style here (`%%%%%%%`/`+++++++`), which is the shape `unwrap` reads.
 */

/** A test spawns jj a dozen times and node once: 60 s leaves room on a loaded machine, a healthy run takes 1–4 s. */
const timeout = 60_000

const map = `# Feature map

## Map

| Feature | Defined in | Operations | CLI | Evidence |
| ------- | ---------- | ---------- | --- | -------- |
| threads | \`plugins/threads\` | \`threads.create\` | \`notre threads new\` | none |
| usage | \`plugins/observability\` | \`usage.report\` | \`notre usage\` | none |
`

const run = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true, stdin: 'ignore' }),
      )
      const [exitCode, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.all))], { concurrency: 'unbounded' })

      return { exitCode: Number(exitCode), output }
    }),
  )

const checked = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.flatMap(run(input), result =>
    result.exitCode === 0
      ? Effect.succeed(result.output)
      : Effect.die(new Error(`${input.command} ${input.args.join(' ')} exited ${result.exitCode}: ${result.output}`)),
  )

/**
 * A scratch jj repo whose `@` is a conflicted merge of two stacks editing `feature-map.md` the same way two agents do:
 * `sideA` adds `threads.archive` to the threads row, `sideB` adds `usage.record` to usage and a whole `lanterns` row.
 * The registry listing holds every operation of both sides, so the tool has an answer for every cell.
 */
const conflicted = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-map-fix-' })
    const repo = path.join(root, 'repo')
    const config = path.join(root, 'jj.toml')
    yield* fs.writeFileString(config, '[user]\nname = "Map Fix Test"\nemail = "map-fix@example.invalid"\n')
    const env = { JJ_CONFIG: config }
    const jj = (args: ReadonlyArray<string>) => checked({ command: 'jj', args: ['--no-pager', '--color', 'never', '-R', repo, ...args], cwd: root, env })
    yield* fs.makeDirectory(repo)
    yield* checked({ command: 'jj', args: ['git', 'init', '--colocate', repo], cwd: root, env })
    const exec = (yield* Host).execPath
    const file = path.join(repo, 'feature-map.md')
    yield* fs.writeFileString(file, map)
    yield* jj(['describe', '-m', 'chore: base'])
    yield* jj(['bookmark', 'create', 'base', '-r', '@'])
    yield* jj(['new', 'base'])
    yield* fs.writeFileString(file, map.replace('`threads.create` |', '`threads.archive` `threads.create` |'))
    yield* jj(['bookmark', 'create', 'sideA', '-r', '@'])
    yield* jj(['new', 'base'])
    yield* fs.writeFileString(
      file,
      map
        .replace('`usage.report` |', '`usage.report` `usage.record` |')
        .replace('| usage |', '| lanterns | `plugins/threads` | `lanterns.light` | `notre ops run lanterns.light` | none |\n| usage |'),
    )
    yield* jj(['bookmark', 'create', 'sideB', '-r', '@'])
    yield* jj(['new', 'sideA', 'sideB', '-m', 'merge'])
    const conflicts = yield* jj(['resolve', '--list'])
    expect(conflicts).toContain('feature-map.md')
    const listing = path.join(root, 'ops.json')
    yield* fs.writeFileString(
      listing,
      `${JSON.stringify(['lanterns.light', 'threads.archive', 'threads.create', 'usage.record', 'usage.report'].map(id => ({ id })))}\n`,
    )

    const cli = path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'main.ts')
    const fix = (extra: ReadonlyArray<string>) =>
      run({
        command: exec,
        args: [cli, 'map', '--fix', '--map', file, '--registry', listing, ...extra],
        cwd: repo,
        env: { HOME: root, NO_COLOR: '1' },
      })
    return { repo, file, fix, text: () => fs.readFileString(file) }
  })

it.effect(
  'resolves a real jj conflict in a generated file by regenerating it from the registry, not by picking a side',
  () =>
    Effect.gen(function* () {
      const scratch = yield* conflicted()
      const result = yield* scratch.fix([])
      expect(result.output).toContain('map --fix: 2 operations cell(s) from the registry (threads, usage), 0 staged row(s)')
      expect(result.exitCode).toBe(0)
      const text = yield* scratch.text()
      expect(text).toBe(`# Feature map

## Map

| Feature | Defined in | Operations | CLI | Evidence |
| ------- | ---------- | ---------- | --- | -------- |
| threads | \`plugins/threads\` | \`threads.archive\` \`threads.create\` | \`notre threads new\` | none |
| usage | \`plugins/observability\` | \`usage.record\` \`usage.report\` | \`notre usage\` | none |
| lanterns | \`plugins/threads\` | \`lanterns.light\` | \`notre ops run lanterns.light\` | none |
`)
      // A second run is the same answer: the fix is idempotent, so a lander can run it twice.
      expect((yield* scratch.fix([])).output).toContain('no change')
    }).pipe(Effect.provide(NodeServices.layer)),
  timeout,
)

it.effect(
  'stages a TODO row for a namespace nobody mapped and fails the check, naming the cells a person writes',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* conflicted()
      const listing = path.join(scratch.repo, 'widgets.json')
      yield* fs.writeFileString(listing, `${JSON.stringify(['threads.create', 'usage.report', 'widgets.build'].map(id => ({ id })))}\n`)
      const result = yield* run({
        command: (yield* Host).execPath,
        args: [path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'main.ts'), 'map', '--fix', '--map', scratch.file, '--registry', listing],
        cwd: scratch.repo,
        env: { HOME: scratch.repo, NO_COLOR: '1' },
      })
      expect(result.exitCode).not.toBe(0)
      expect(result.output).toContain('map --fix: 0 operations cell(s) from the registry, 1 staged row(s) (widgets)')
      expect(result.output).toContain('✗ todo: `TODO` in row widgets')
      expect(result.output).toContain('node --run map -- --fix')
      expect(yield* scratch.text()).toContain('| widgets | TODO | `widgets.build` | TODO | TODO |')
    }).pipe(Effect.provide(NodeServices.layer)),
  timeout,
)
