import { contribute, defineOperation, definePlugin, whenLoaded } from '@maocode/kernel'
import type { UiContribution } from '@maocode/docklayout/contracts'
import { uiContributions } from '@maocode/docklayout/contracts'
import { exposeTools } from '@maocode/mcp/contracts'
import { Config, Effect, FileSystem, Option, Schedule, Schema } from 'effect'

/**
 * A scratch tool that answers only once a file exists, loaded by the dev app through `MAOCODE_WEB_PLUGINS`: it is how a
 * browser test watches a call that is still running, and then watches it finish, without a sleep and without a test hook
 * in the product. Two switches, both read from the dev process's environment:
 *
 * - `MAOCODE_G2_GATE` (`/tmp/…/released`): the file the call waits for. The test writes it to release the call.
 * - `MAOCODE_G2_HIDE_TIMING=1`: the negative control. This plugin filters the timing slot item
 *   (`turn-summary.tool-meta`) out of `ui.contributions`, so the same fixture draws the row with no timing beside it and
 *   the running assertion has nothing to find. It uses the product's own contribution seam, so no product code changes.
 */

const gateVariable = 'MAOCODE_G2_GATE'
const hideTimingVariable = 'MAOCODE_G2_HIDE_TIMING'

/** How often the held call looks for its gate, and how many looks before it gives up (a minute, then it answers). */
const pollMillis = 100
const polls = 600

/**
 * One read-only tool the agent may call: a query, so the loop runs it without an approval card. Its answer says whether
 * the gate opened, so a gate the test forgot to open finishes the turn instead of hanging it.
 */
export const held = defineOperation({
  id: 'g2.hold',
  kind: 'query',
  description: 'Holds its answer until the file named by MAOCODE_G2_GATE exists, then says whether it opened. A scratch tool, loaded only by a web test.',
  input: Schema.Struct({}),
  output: Schema.Struct({ released: Schema.Boolean }),
})

/**
 * `ui.contributions` without the timing slot item: the timing UI, disabled by a fixture rather than by config. A finalize
 * applies in reverse order, so this one declares itself before the agent loop's own (`ui-agent-loop`, the contribution
 * that adds the timing item) to see the list the loop added to.
 */
const hideTiming = whenLoaded(
  contribute(uiContributions).finalize({
    name: 'g2-hide-timing',
    before: ['agent-loop/ui-agent-loop'],
    map: (entries: ReadonlyArray<UiContribution>) =>
      Effect.succeed(entries.filter(entry => !(entry._tag === 'SlotItem' && entry.slot === 'timeline.tool.meta'))),
  }),
)

export default definePlugin({
  id: 'g2-held-tool',
  version: '1.0.0',
  operations: [held],
  setup: Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const gate = yield* Config.option(Config.String(gateVariable))
    const hidden = yield* Config.option(Config.String(hideTimingVariable))
    return [
      contribute(held).impl({
        name: 'gate',
        run: () =>
          Effect.gen(function* () {
            const file = Option.getOrUndefined(gate)
            if (file === undefined) return yield* Effect.die(new Error(`${gateVariable} is unset: the fixture has no file to wait for`))
            return yield* fileSystem.exists(file).pipe(
              Effect.orDie,
              Effect.repeat({ until: (found: boolean) => found, schedule: Schedule.spaced(`${pollMillis} millis`), times: polls }),
              Effect.map(released => ({ released })),
            )
          }),
      }),
      exposeTools({ name: 'g2', entries: [{ _tag: 'Tool', operation: held.id }] }),
      ...(Option.getOrUndefined(hidden) === '1' ? [hideTiming] : []),
    ]
  }),
})
