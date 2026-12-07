import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The command files `apps/cli` may still hold, and why. Every other command is a plugin's `cli` contribution: it is
 * declared in the plugin manifest (so help, completion and the typo guard never load it) and its module lives in the
 * plugin's package (`@maocode/budgets/cli/budgets`). A new hand-written file costs every `mao` boot and bypasses that
 * API, so adding one without a row here fails until the author moves it to the owning plugin — or records why the
 * bootstrap itself must keep it.
 *
 * Every reason starts with `keep:`: a row says what the bootstrap keeps and why, never that the file is still waiting for
 * a move. A row that says the latter is a move this list would hide, and the move deletes it instead.
 */
const coreCommands = {
  'chat.ts': 'keep: interactive turn loop (`mao chat`) is a REPL-family entry',
  'completion-scripts.ts': 'keep: installs shell completion',
  'completions.ts': 'keep: shell completion needs the command tree it completes',
  'guide.ts': 'keep: the guide is help text (`mao guide`)',
  'headless.ts': 'keep: `-p/--print` one-shot turn entry',
  'lkg.ts': 'keep: last-known-good recovery must run without a kernel',
  'logs.ts': 'keep: reads this CLI’s own shared-server log slot',
  'ops.ts': 'keep: registry introspection (`mao ops *`)',
  'plugin-history.ts': 'keep: `plugins revert` and `plugins forget` call the hot-plugin host, which is the boot a plugin cannot reach',
  'repl.ts': 'keep: the REPL entry',
  'replay.ts': 'keep: `mao replay` records and plays a session offline, with no kernel reached',
  'serve-install.ts': 'keep: `mao serve install` writes the service unit',
  'serve-restart-client.ts':
    'keep: `mao serve restart` asks the running `mao serve` for serve.restart, which that process implements itself: no plugin owns the server it replaces',
  'serve-restart.ts':
    'keep: the managed-service restart an update owes is a module the update path calls, not a command (`mao serve install` keeps its own beside it)',
  'serve.ts': 'keep: `mao serve` entry',
  'setup-web.ts': 'keep: `mao setup --web` finds or starts this home’s `mao serve` before any plugin loads',
  'setup.ts':
    'keep: guided onboarding routes the walk before any plugin loads; the walk engine is the plugin manager’s (`@maocode/plugin-manager/cli/setup-walk`)',
  'status.ts': 'keep: runtime.info is the runtime core, not a plugin',
  'tools.ts': 'keep: the generic any-operation call (`mao tool`)',
  'trust.ts': 'keep: trust gates plugin loading itself',
  'tui.ts': 'keep: the TUI entry',
  'upgrade.ts': 'keep: upgrade must run without a kernel',
} satisfies Record<string, string>

describe('core command files', () => {
  it.effect('are exactly the allowlisted bootstrap commands, each with its reason', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = path.resolve(import.meta.dirname, '..', 'src', 'commands')
      const files = (yield* fs.readDirectory(directory)).filter(file => file.endsWith('.ts')).sort()
      const declared = Object.keys(coreCommands).sort()
      assert.deepStrictEqual(
        files,
        declared,
        'A new hand-written command in apps/cli/src/commands must move to the owning plugin: declare it in that plugin’s `maocode.cli` manifest and export a `defineCliCommand` module from `./cli/*`, so help never boots the plugin. Only the bootstrap commands stay here, each with its reason in apps/cli/test/core-commands.test.ts.',
      )
      for (const [file, reason] of Object.entries(coreCommands))
        assert.isTrue(
          reason.startsWith('keep:'),
          `${file} must open its reason with \`keep:\`: a row that says the file still moves to a plugin is a move this list hides, so delete the row when the move lands instead of recording it here`,
        )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
