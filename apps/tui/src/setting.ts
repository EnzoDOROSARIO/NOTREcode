import { installationHomeOf, readFileSettings } from '@notrecode/runtime-contracts/cli-settings'
import { Host } from '@notrecode/host'
import { Effect, Path } from 'effect'

/**
 * `tui.mouse` from the installation's config.json: clicks and wheel scrolling, on unless the person turned them off.
 *
 * Read through `readFileSettings`, never through `@notrecode/runtime`'s `runtimePaths`/`loadInstallation`: the thin client
 * is bundled without a project runtime (`apps/cli/test/thin-import-graph.test.ts` pins that), and both of this package's
 * commands want the same answer, so there is one reader.
 */
export const mouseSetting = Effect.gen(function* () {
  const path = yield* Path.Path
  const host = yield* Host
  const read = yield* readFileSettings({ home: installationHomeOf({ env: yield* host.env, path }) })

  return read.settings.tui?.mouse
}).pipe(Effect.orElseSucceed(() => undefined))
