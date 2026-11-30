import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { serveUnit, type ServiceCommand } from '../src/commands/serve-install.ts'
import { scratch } from './harness.ts'

/**
 * plans/17 SEC3: `mao serve install` writes a launchd agent on macOS, and nothing ever made launchd start one. The unit
 * shape was asserted as text (`serve-install.test.ts`); here the agent is generated for an argv whose paths hold spaces
 * and `&`, handed to Apple's own parser (`plutil`), and — behind `MAOCODE_SERVE_INSTALL_LIVE=1` — bootstrapped under a
 * label unique to this run in the caller's own `gui/$UID` domain, on a scratch home and an ephemeral port, then booted
 * out and checked gone.
 *
 * This is the parser lane: it runs on any macOS and proves the escaping, so a wrong `&` is red without a machine whose
 * launchd may register an agent. It never writes to `~/Library/LaunchAgents`, and it names neither the production label
 * nor the default port: the fixture replaces only the plist `Label`.
 */

const darwin = globalThis.process.platform === 'darwin'

/** One finished command: what it wrote and how it exited; a command the platform cannot spawn is exit 1 with its message. */
const run = (command: string, args: ReadonlyArray<string>, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { cwd, stdin: 'ignore' }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  ).pipe(Effect.catchTag('PlatformError', error => Effect.succeed({ stdout: '', stderr: error.message, exitCode: 1 })))

/** What `plutil -convert json` gives back, typed: the same keys the generated plist writes. */
const Parsed = Schema.Struct({
  Label: Schema.String,
  ProgramArguments: Schema.Array(Schema.String),
  WorkingDirectory: Schema.String,
  StandardOutPath: Schema.String,
  EnvironmentVariables: Schema.Record(Schema.String, Schema.String),
})
const parsePlist = Schema.decodeUnknownSync(Schema.fromJsonString(Parsed))

/** `plutil -lint`: Apple's parser accepting the file, or the line that says why not. */
const lint = (file: string, cwd: string) => run('plutil', ['-lint', file], cwd)

/** `plutil -convert json -o -`: the plist as data, so an argument can be compared to the argv it came from. */
const asJson = (file: string, cwd: string) => run('plutil', ['-convert', 'json', '-o', '-', file], cwd)

/** A label nothing else on this machine holds, so a stale registration or a real install can never be touched. */
const uniqueLabel = () => `dev.maocode.launchd-proof.${globalThis.crypto.randomUUID().slice(0, 8)}`

/** The generated agent, with only its `Label` replaced: the production label would boot the owner's own service. */
const agentFor = (options: Parameters<typeof serveUnit.launchdAgent>[0], label: string) =>
  serveUnit.launchdAgent(options).replaceAll('com.maocode.serve', label)

/**
 * The escaping proof, run against one plist: Apple's parser accepts it, every argument decodes back to the exact string
 * the generator was handed, and one unescaped `&` — the mutation — is refused. The last step is what makes the first two
 * mean something: a parser that accepted both files would prove nothing about `xmlEscape`.
 */
const escapeProof = (input: { readonly file: string; readonly text: string; readonly command: ServiceCommand; readonly cwd: string }) =>
  Effect.gen(function* () {
    const accepted = yield* lint(input.file, input.cwd)
    assert.strictEqual(accepted.exitCode, 0, `launchd would refuse this plist: ${accepted.stderr}${accepted.stdout}`)
    assert.include(accepted.stdout, 'OK')

    const decoded = yield* asJson(input.file, input.cwd)
    assert.strictEqual(decoded.exitCode, 0, decoded.stderr)
    const plist = parsePlist(decoded.stdout)
    assert.deepStrictEqual(plist.ProgramArguments, [input.command.executable, ...input.command.args], 'argv round-trips through launchd’s own parser')

    // The mutation, applied in memory and never installed: `&` where the generator writes `&amp;`. This is the shape a
    // generator that forgot to escape would write, and launchd's parser (hence `plutil`) must reject it.
    const unescaped = input.text.replace('&amp;', '&')
    assert.notStrictEqual(unescaped, input.text, 'the fixture carries a `&`, so there is an escape to mutate')
    const mutated = `${input.file}.mutated.plist`
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(mutated, unescaped)
    const rejected = yield* lint(mutated, input.cwd)
    assert.notStrictEqual(rejected.exitCode, 0, `plutil accepted an unescaped \`&\`, so the lint above proves nothing:\n${unescaped}`)
    return { accepted: accepted.stdout.trim(), rejected: `${rejected.stderr}${rejected.stdout}`.trim().split('\n')[0] ?? '', plist }
  })

describe.skipIf(!darwin)('mao serve install: the launchd agent', () => {
  it.live(
    'parses under plutil and gives back the argv it was generated from, with spaces and & intact',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          // A path a person can produce (`/opt/mao proof & co`): both characters that break a naive generator, in the
          // executable, in an argument, in the home and in the working directory.
          const space = path.join(dirs.root, 'mao proof & co')
          const command: ServiceCommand = {
            executable: path.join(space, 'bin', 'node copy'),
            args: [path.join(space, 'dist', 'mao bundle.mjs'), 'serve', '--host', '127.0.0.1', '--port', '7340'],
          }
          const label = uniqueLabel()
          const text = agentFor(
            {
              command,
              home: path.join(space, 'home & data'),
              workingDirectory: path.join(space, 'project & notes'),
              host: '127.0.0.1',
              port: 7340,
            },
            label,
          )
          const file = path.join(dirs.root, `${label}.plist`)
          yield* fs.writeFileString(file, text)

          const proof = yield* escapeProof({ file, text, command, cwd: dirs.root })
          assert.strictEqual(proof.plist.Label, label, 'only the label moved: the rest is the generator’s own output')
          assert.strictEqual(proof.plist.WorkingDirectory, path.join(space, 'project & notes'))
          assert.strictEqual(proof.plist.EnvironmentVariables['MAOCODE_HOME'], path.join(space, 'home & data'))
          assert.include(proof.plist.StandardOutPath, 'home & data/logs/serve.log')
          for (const argument of proof.plist.ProgramArguments)
            assert.notInclude(argument, '&amp;', 'a decoded argument carries the `&` a person wrote, never the escape')
        }).pipe(Effect.provide(NodeServices.layer), Effect.orDie),
      ),
    // Two `plutil` runs on a file this test wrote; a loaded machine is the only reason it would need more than a second.
    30_000,
  )
})
