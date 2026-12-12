import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { checkIsolatedGrants, compactCause } from '../src/isolation.ts'

// A real `node --permission` child imports the fixture, so the failure takes seconds to reach the report.
const boot = 30_000

/** The fixture's first sentence: what a person acts on, and what a report line keeps. */
const firstSentence = 'no telemetry key.'
/** The fixture's second line: what the child's import error carries behind the sentence, and what a report drops. */
const secondLine = 'and then a second line naming something else entirely, which nobody should read'

const graphemesOf = (text: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length

describe('a failed isolated load', () => {
  it.live(
    'gives one compact cause and its recovery, not the child’s second line',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'broken-' })
        yield* fs.writeFileString(path.join(directory, 'plugin.ts'), `throw new Error('${firstSentence}\\n${secondLine}')\n`)
        const check = yield* checkIsolatedGrants({
          id: 'broken',
          version: '1.0.0',
          operations: [],
          // Granted `net` so the child starts where no network sandbox can run (the GitHub runner forbids unprivileged user
          // namespaces): this test claims what a failed isolated load reports, not the network denial.
          target: { directory, entry: 'plugin.ts', grant: { read: [], write: [], childProcess: false, net: true, secrets: [], operations: [] } },
          base: [],
        })
        // The verdict is what it was: a load that did not happen fails the check.
        assert.strictEqual(check.check, 'isolated-grants')
        assert.strictEqual(check.status, 'fail')
        const [finding] = check.findings
        const message = finding?.message ?? ''
        assert.include(message, 'the isolated load ended Kept: ', 'the tag still names how the load ended')
        assert.include(message, firstSentence, 'the cause keeps the sentence the plugin failed with')
        assert.notInclude(message, secondLine, 'the second line the child’s error carried is not a report’s line')
        assert.notInclude(message, '\n', 'one line: no raw child error, no stack')
        assert.include(finding?.fix ?? '', 'capabilities.access of notrecode.plugin.json', 'the recovery is the one a person acts on')
        const cause = message.slice('the isolated load ended Kept: '.length)
        assert.isTrue(cause.endsWith(firstSentence), `the cause ends on the sentence that failed: ${cause}`)
        assert.isAtMost(graphemesOf(cause), 161, 'one report line')
        assert.notInclude(cause, ' at ', 'no stack frame rides along')
      }).pipe(Effect.provide(NodeServices.layer)),
    boot,
  )

  it('summarizes a cause to its first sentence, and bounds it to one report line', () => {
    // Nothing after the first sentence: whatever the child appended to its message is not a report's line.
    assert.strictEqual(compactCause('it broke.'), 'it broke.')
    assert.strictEqual(compactCause('first line\nsecond line'), 'first line')
    assert.strictEqual(compactCause('cause one. ' + 'rest '.repeat(80)), 'cause one.')
    // A dot inside a path ends no sentence: the cause keeps `plugin.ts:` and runs on to the dot that does.
    assert.strictEqual(compactCause('file:///tmp/x/plugin.ts: telemetry key missing.'), 'file:///tmp/x/plugin.ts: telemetry key missing.')
    // A sentence longer than a report line keeps its end, where the failure names itself, and marks where it starts.
    const long = compactCause(`${'scaffolding '.repeat(30)}the plugin needs a key.`)
    assert.isTrue(long.startsWith('…'), long)
    assert.isTrue(long.endsWith('the plugin needs a key.'), long)
    assert.isAtMost(graphemesOf(long), 161)
    // A line with no sentence end is cut on a word at the width, and the cut says so.
    assert.strictEqual(compactCause('word '.repeat(80)), `${'word '.repeat(32).trimEnd()}…`)
    // Neither cut goes through a character: the width counts what a person sees.
    const unbroken = compactCause('x'.repeat(400))
    assert.strictEqual(graphemesOf(unbroken), 161)
    assert.isTrue(unbroken.endsWith('…'))
    assert.strictEqual(compactCause('👍'.repeat(200)), `${'👍'.repeat(160)}…`)
  })
})
