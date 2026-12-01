import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { recordOutput, runCliIn, scratch, startCli } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * A plugin that stands in for the peer probe while this test runs (`plans/work/team-space.md`, batch T): the runs plugin
 * ships the contract, but nothing in this installation scans a peer yet, so the only way to prove what `mao status`
 * renders for a live answer is to answer for it.
 *
 * It wraps `runs.elsewhere` (no impl of its own, so the built-in contract and its errors stay the runs plugin's) and
 * writes every input it was called with to `MAOCODE_ELSEWHERE_RECORD`, one JSON object per line: that file is what proves
 * the default call sends `{}` and `--probe` sends `{probe: true}`. `MAOCODE_ELSEWHERE_FIXTURE=quiet` makes the probe
 * report no active run, which is an installation whose peers all answered.
 */
const fixtureFiles = {
  'maocode.plugin.json': JSON.stringify({
    id: 'elsewhere-fixture',
    name: 'Elsewhere fixture',
    description: 'Answers `runs.elsewhere` from a fixture, so a status probe can be checked without a peer.',
    version: '1.0.0',
    entry: 'src/elsewhere.ts',
  }),
  'src/elsewhere.ts': `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'

const runsElsewhere = defineOperation({
  id: 'runs.elsewhere',
  kind: 'query',
  description: 'The fixture that answers for the runs plugin while a status probe is checked.',
  input: Schema.Struct({ probe: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Unknown,
})

/** One thread another installation holds: the fields the Elsewhere block reads, and the cache's own. */
const Thread = Schema.Struct({
  owner: Schema.String,
  threadId: Schema.String,
  title: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
})

const at = 1_764_000_000_000

const report = (options: { readonly probe: boolean; readonly quiet: boolean }) => ({
  servers: [{ name: 'linux' }],
  machines: [],
  workers: [],
  shared: [
    { owner: 'peer-a', threadId: 'th-shared', title: 'Fix the flaky test', state: 'running', updatedAt: at },
  ],
  team: null,
  // A cached share arrives without asking anyone; what runs elsewhere only arrives after a probe answers.
  runs: options.probe ? (options.quiet ? [] : [{ owner: 'peer-a', threadId: 'th-live', title: 'Run the migration', state: 'waitingApproval', updatedAt: at }]) : null,
  unreachable: options.probe && !options.quiet ? [{ name: 'peer-b', reason: 'timed out after 2 s' }] : [],
})

/** One line per call, so the test reads the inputs the command really sent, in order. */
const append = (file: string, line: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const current = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
    yield* fs.writeFileString(file, current + line + '\\n')
  })

export default definePlugin({
  id: 'elsewhere-fixture',
  version: '1.0.0',
  setup: Effect.gen(function* () {
    const record = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_ELSEWHERE_RECORD')))
    const quiet = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_ELSEWHERE_FIXTURE'))) === 'quiet'
    return [
      contribute(runsElsewhere).around({
        name: 'fixture',
        wrap: () => input =>
          Effect.gen(function* () {
            const probe = input.probe === true
            if (record !== undefined) yield* append(record, JSON.stringify(probe ? { probe: true } : {}))
            return report({ probe, quiet })
          }),
      }),
    ]
  }),
})
`,
}

describe('mao status --probe', () => {
  live(
    'status requests a live probe only when asked and renders partial results',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        // Beside the scratch home, which its finalizer removes: the install reads this source, and the plugin copies the
        // shims it resolves `@maocode/kernel` and `effect` through next to the installed file.
        const root = dirs.root
        const source = path.join(root, 'fixture')
        for (const [name, text] of Object.entries(fixtureFiles)) {
          yield* fs.makeDirectory(path.dirname(path.join(source, name)), { recursive: true })
          yield* fs.writeFileString(path.join(source, name), text)
        }
        const record = path.join(root, 'probe.jsonl')
        // The one token the server accepts and the operations it serves, before the install writes its own section: a
        // second write here would drop the plugin's enabled flag and the probe would never reach the fixture.
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({
            server: {
              tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }],
              expose: ['@default', '@admin', '@ui'],
            },
          }),
        )
        const env = { MAOCODE_SECRET_ME: 'me-token', MAOCODE_ELSEWHERE_RECORD: record }
        const mao = (args: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}) =>
          runCliIn({ home: dirs.home, project: dirs.project, args, env: { ...env, ...extra } })
        const installed = yield* mao(['plugins', 'install', source, '--grant', 'trusted'])
        assert.isTrue(installed.success, installed.output)

        /** Every input the fixture saw so far, in the order the calls arrived. */
        const sent = Effect.map(fs.readFileString(record).pipe(Effect.orElseSucceed(() => '')), text => text.split('\n').filter(line => line !== ''))

        // Nothing was asked: the call carries `{}`, so an installation that cannot scan its peers pays no scan for simply
        // printing its screen.
        const alone = yield* mao(['status'])
        assert.isTrue(alone.success, alone.output)
        assert.deepStrictEqual(yield* sent, ['{}'])
        assert.match(alone.stdout, /^Elsewhere$/mu)
        // The cached share is a place this installation holds; nothing claims what runs there.
        assert.match(alone.stdout, /^ {2}shared “Fix the flaky test” running · peer-a · mao threads remote list$/mu)
        assert.match(alone.stdout, /^ {2}not probed: cached places only · mao status --probe$/mu)
        assert.notInclude(alone.stdout, 'unreachable')
        assert.notInclude(alone.stdout, 'probe unavailable')
        // "Nothing runs here" keeps meaning exactly here, and the line names the check nobody ran.
        assert.match(alone.stdout, /^· nothing runs here · elsewhere not checked \(mao servers list, mao harness peers\)$/mu)

        // Asked: the flag travels as `{probe: true}` and the screen shows what answered and what did not, each with the
        // command that shows more of it.
        const probed = yield* mao(['status', '--probe'])
        assert.isTrue(probed.success, probed.output)
        assert.deepStrictEqual(yield* sent, ['{}', '{"probe":true}'])
        assert.match(probed.stdout, /^ {2}live “Run the migration” waiting for you · peer-a · mao threads remote list$/mu)
        assert.match(probed.stdout, /^ {2}unreachable peer-b: timed out after 2 s · mao harness peers$/mu)
        assert.notInclude(probed.stdout, 'not probed')
        assert.match(probed.stdout, /^· nothing runs here$/mu)

        // An installation pointed at its own server asks the same question there: the probe is a fact about the
        // installation, not about this shell.
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        const url = yield* server.nextLine
        yield* Effect.addFinalizer(() => Effect.asVoid(server.stop))

        const remote = yield* mao(['status', '--remote-url', url])
        assert.isTrue(remote.success, remote.output)
        assert.deepStrictEqual(yield* sent, ['{}', '{"probe":true}', '{}'], remote.output)
        assert.match(remote.stdout, /^ {2}shared “Fix the flaky test” running · peer-a · mao threads remote list$/mu)

        const remoteProbe = yield* mao(['status', '--probe', '--remote-url', url])
        assert.isTrue(remoteProbe.success, remoteProbe.output)
        assert.deepStrictEqual(yield* sent, ['{}', '{"probe":true}', '{}', '{"probe":true}'])
        assert.match(remoteProbe.stdout, /^ {2}live “Run the migration” waiting for you · peer-a · mao threads remote list$/mu)
        assert.match(remoteProbe.stdout, /^ {2}unreachable peer-b: timed out after 2 s · mao harness peers$/mu)
        yield* recordOutput({
          name: 'status-elsewhere-probe',
          command: 'mao status --remote-url <url>',
          // The two answers a person compares: the cached places it already knows, and the same screen after asking.
          text: `${remote.stdout}\n$ mao status --probe --remote-url <url>\n${remoteProbe.stdout}\n# The rows are the fixture’s (status-elsewhere-probe.test.ts answers for runs.elsewhere): this installation’s\n# runs plugin takes probe and still reads its own data, so its block ends “probe unavailable” instead.\n`,
          replace: [
            [dirs.home, '<home>'],
            [dirs.project, '<project>'],
            [url, '<url>'],
          ],
        })

        // `--json` is the operation's own answer, unchanged and without a line of the block: a script never parses text.
        const json = yield* mao(['status', '--probe', '--json'])
        assert.isTrue(json.success, json.output)
        const answer: unknown = JSON.parse(json.stdout)
        const elsewhere = Schema.is(Schema.Struct({ elsewhere: Schema.Json }))(answer) ? answer.elsewhere : undefined
        assert.deepStrictEqual(elsewhere, {
          servers: [{ name: 'linux' }],
          machines: [],
          workers: [],
          shared: [{ owner: 'peer-a', threadId: 'th-shared', title: 'Fix the flaky test', state: 'running', updatedAt: 1_764_000_000_000 }],
          team: null,
          runs: [{ owner: 'peer-a', threadId: 'th-live', title: 'Run the migration', state: 'waitingApproval', updatedAt: 1_764_000_000_000 }],
          unreachable: [{ name: 'peer-b', reason: 'timed out after 2 s' }],
        })
        assert.notInclude(json.stdout, 'Elsewhere')
        assert.notInclude(json.stdout, 'nothing runs here')

        // Every peer answered and none of them runs something: that is a different answer from "not checked" and from
        // "somebody did not answer", and the block says which one it is.
        const quiet = yield* mao(['status', '--probe'], { MAOCODE_ELSEWHERE_FIXTURE: 'quiet' })
        assert.isTrue(quiet.success, quiet.output)
        assert.match(quiet.stdout, /^ {2}no active runs reported elsewhere$/mu)
        assert.notInclude(quiet.stdout, 'unreachable')
        assert.notInclude(quiet.stdout, 'probe unavailable')
      }),
    180_000,
  )

  live(
    'an installation whose probe is not wired says so instead of claiming nobody else runs anything',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        // The real runs plugin: `runs.elsewhere` takes `probe` and answers from this installation only, so the screen
        // must not dress a local read up as a live scan of every peer.
        const probed = yield* mao(['status', '--probe'])
        assert.isTrue(probed.success, probed.output)
        assert.match(probed.stdout, /^· nothing runs here$/mu)
        assert.match(probed.stdout, /^Elsewhere$/mu)
        assert.match(probed.stdout, /^ {2}probe unavailable: no live scan \(mao ops describe runs.elsewhere\)$/mu)
        assert.notInclude(probed.stdout, 'elsewhere not checked')

        const answer: unknown = JSON.parse((yield* mao(['status', '--probe', '--json'])).stdout)
        const elsewhere = Schema.is(Schema.Struct({ elsewhere: Schema.Struct({ runs: Schema.Json, unreachable: Schema.Json }) }))(answer)
          ? answer.elsewhere
          : undefined
        // The "not checked" of the wire is preserved: nothing here invents a scan the operation did not do.
        assert.isNull(elsewhere?.runs)
        assert.deepStrictEqual(elsewhere?.unreachable, [])
      }),
    40_000,
  )
})
