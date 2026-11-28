#!/usr/bin/env -S node --max-semi-space-size=2
/**
 * The entry imports only `version.ts` eagerly (import-free, so the bundler inlines it): the CLI loads from `start.ts` on
 * demand, so a build whose modules fail to load or evaluate still reaches the last-known-good fallback instead of a bare
 * stack trace (README "Last known good build"). If even the fallback cannot load (the breakage is in a chunk it
 * shares), the hint is printed without it. A bare `mao --version` answers here, loading no chunk; `--json --version`,
 * a build `mao-lkg` started and everything else take the full path.
 */
import { claimProcessName, titleProcess } from '@maocode/host/process-name'
import { versionLabel } from './version.ts'

/** A system monitor shows `mao <command>` from the first millisecond, before the command's own module loads. */
const titleFromArgs = (args: ReadonlyArray<string>): string => {
  const [command] = args
  // A leading global flag (`mao -p … tui`) names no command, and its value is not one either.
  if (command === undefined || command.startsWith('-')) return 'mao'
  if (command === '__supervisor') return 'mao supervisor'
  return `mao ${command}`
}

const bootFailed = (error: unknown) =>
  import('./lkg/boot-failure.ts').then(
    module => module.handleBootFailure(error),
    () => {
      console.error('hint: mao and its last-known-good fallback both failed to load; run the pinned build directly: mao-lkg <same arguments>')
      throw error
    },
  )

const args = globalThis.process?.argv.slice(2) ?? []
// Named before anything else loads: `ps -o comm=` and a desktop monitor read the kernel's name, not argv, so an unnamed
// process shows `MainThread` (Node's main thread) or the executable's file name (Bun). Each command refines this once it
// knows its port, project or plugin. This entry owns the name: a test runner that imports a command keeps its own.
claimProcessName()
titleProcess(titleFromArgs(args))
// The build `mao-lkg` starts takes the full path even here: its boot warns when the installation's data is newer.
const launchedAsLkg = (globalThis.process?.env.MAOCODE_LKG_ID ?? '') !== ''
/** The opt-in boot trace is armed here: its first row predates the runtime it measures (`start.ts`). */
const bootTrace = (globalThis.process?.env.MAOCODE_BOOT_TRACE ?? '') === '1'
if (args.length === 1 && args[0] === '--version' && !launchedAsLkg) console.log(`mao ${versionLabel}`)
// A compiled binary embeds its modules in `$bunfs`, so the supervisor, a `.ts` entry the processes plugin spawns through
// `node` from a source checkout, cannot start there. It runs the same daemon module from inside the bundle instead:
// `mao __supervisor --home <MAOCODE_HOME>` (`@maocode/processes/supervisor/daemon`).
else if (args[0] === '__supervisor') import('@maocode/processes/supervisor/daemon').then(module => module.runSupervisor()).catch(bootFailed)
else import('./start.ts').then(module => module.start({ onBootFailure: bootFailed, bootTrace }), bootFailed)
