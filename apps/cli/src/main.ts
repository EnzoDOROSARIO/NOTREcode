#!/usr/bin/env -S node --max-semi-space-size=2
/**
 * The entry imports only `version.ts` eagerly (import-free, so the bundler inlines it): the CLI loads from `start.ts` on
 * demand, so a build whose modules fail to load or evaluate still reaches the last-known-good fallback instead of a bare
 * stack trace (README "Last known good build"). If even the fallback cannot load (the breakage is in a chunk it
 * shares), the hint is printed without it. A bare `mao --version` answers here, loading no chunk; `--json --version`,
 * a build `mao-lkg` started and everything else take the full path.
 */
import { versionLabel } from './version.ts'

const bootFailed = (error: unknown) =>
  import('./lkg/boot-failure.ts').then(
    module => module.handleBootFailure(error),
    () => {
      console.error('hint: mao and its last-known-good fallback both failed to load; run the pinned build directly: mao-lkg <same arguments>')
      throw error
    },
  )

const args = globalThis.process?.argv.slice(2) ?? []
// The build `mao-lkg` starts takes the full path even here: its boot warns when the installation's data is newer.
const launchedAsLkg = (globalThis.process?.env.MAOCODE_LKG_ID ?? '') !== ''
if (args.length === 1 && args[0] === '--version' && !launchedAsLkg) console.log(`mao ${versionLabel}`)
// A compiled binary embeds its modules in `$bunfs`, so the supervisor, a `.ts` entry the processes plugin spawns through
// `node` from a source checkout, cannot start there. It runs the same daemon module from inside the bundle instead:
// `mao __supervisor --home <MAOCODE_HOME>` (`@maocode/processes/supervisor/daemon`).
else if (args[0] === '__supervisor') import('@maocode/processes/supervisor/daemon').then(module => module.runSupervisor()).catch(bootFailed)
else import('./start.ts').then(module => module.start({ onBootFailure: bootFailed }), bootFailed)
