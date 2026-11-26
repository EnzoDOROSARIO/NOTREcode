import * as NodeServices from '@effect/platform-node/NodeServices'
import { activityList } from '@maocode/activity/contracts'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { recordOutput, runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * `mao activity` on a scratch installation that loads one plugin file: the timeline shows that plugin generation
 * through the `plugin` kind the runtime contributes, and `--json` decodes to the operation's own output. Only the
 * `plugin` kind is requested, so the recording does not depend on the owners other chunks add. Recorded under
 * `apps/cli/artifacts/` with `MAOCODE_SCREENSHOTS=1`.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** A plugin file that loads without touching any capability: enough for the plugin host to record a generation. */
const plugin = `import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'

export default definePlugin({ id: 'timekeeper', version: '1.0.0', setup: Effect.succeed([]) })
`

const idPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu
const manifestPattern = /\b[0-9a-f]{64}\b/gu

/** Ids, content addresses, epochs and the scratch paths become placeholders, so two runs of a recording diff cleanly. */
const placeholders = (text: string, dirs: Scratch): ReadonlyArray<readonly [string, string]> => [
  [dirs.home, '<home>'],
  [dirs.project, '<project>'],
  ...[...new Set([...text.matchAll(idPattern)].map(match => match[0]))].map((id, index): readonly [string, string] => [id, `<id${index + 1}>`]),
  ...[...new Set([...text.matchAll(manifestPattern)].map(match => match[0]))].map((hash, index): readonly [string, string] => [hash, `<manifest${index + 1}>`]),
]

const session = () => {
  const lines: Array<string> = []
  return {
    lines,
    run: (options: { readonly home: string; readonly project: string; readonly args: ReadonlyArray<string> }) =>
      Effect.gen(function* () {
        const result = yield* runCliIn(options)
        const body = [result.stdout.trimEnd(), result.stderr.trimEnd()].filter(part => part !== '').join('\n')
        const rendered = result.failure === undefined ? body : `${body}\nerror: ${result.failure.message}\nhint: ${result.failure.hint}\n`
        lines.push(`$ mao ${options.args.map(arg => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n${rendered.trimEnd()}`)
        return result
      }),
    text: () => lines.join('\n\n').replace(/\b1[6-9]\d{11}\b/gu, '<ms>'),
  }
}

describe('mao activity', () => {
  live(
    'lists a plugin generation as one timeline row and answers decodable JSON',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
        const home = path.join(import.meta.dirname, '..', '.runtime', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(home, { recursive: true })))
        yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
        yield* fs.writeFileString(path.join(home, 'plugins', 'timekeeper.plugin.ts'), plugin)

        const transcript = session()
        const at = (args: ReadonlyArray<string>) => transcript.run({ home, project: dirs.project, args })

        const timeline = yield* at(['activity', '--since', '2h', '--kinds', 'plugin'])
        assert.isTrue(timeline.success, timeline.output)
        // The `→` line is dimmed, so it goes to stderr; a reader sees both streams together.
        assert.include(timeline.output, '→ mao plugins history')
        assert.match(timeline.output, /info\s+plugin/u)
        assert.notInclude(timeline.output, 'No activity in this window.')

        const encoded = yield* at(['activity', '--since', '2h', '--kinds', 'plugin', '--json'])
        assert.isTrue(encoded.success, encoded.output)
        const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(activityList.output))(encoded.stdout)
        assert.lengthOf(decoded.entries, 1, 'the first load records one generation; a reload of the same files adds nothing')
        assert.deepInclude(decoded.kinds, { kind: 'plugin', state: 'ok', count: 1, message: null })
        for (const entry of decoded.entries) {
          assert.strictEqual(entry.kind, 'plugin')
          assert.strictEqual(entry.inspect, 'mao plugins history')
          assert.match(entry.id, /^plugin:\d+$/u)
        }
        assert.include(decoded.entries.map(entry => entry.title).join('\n'), 'active')

        transcript.lines.length = 0
        const recorded = yield* at(['activity', '--since', '2h', '--kinds', 'plugin'])
        assert.isTrue(recorded.success, recorded.output)
        const text = [recorded.stdout.trimEnd(), recorded.stderr.trimEnd()].filter(part => part !== '').join('\n')
        yield* recordOutput({
          name: 'activity',
          command: 'mao activity --since 2h --kinds plugin',
          text,
          replace: placeholders(text, dirs),
        })
      }),
    // Two CLI boots, each loading the runtime and its plugin host.
    60_000,
  )
})
