import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The command files `apps/cli` may still hold, and why. Every other command is a plugin's `cli` contribution: it is
 * declared in the plugin manifest (so help, completion and the typo guard never load it) and its module lives in the
 * plugin's package (`@maocode/budgets/cli/budgets`). A new hand-written file costs every `mao` boot and bypasses that
 * API, so adding one without a row here fails until the author moves it to the owning plugin — or records why the
 * bootstrap itself must keep it.
 */
const coreCommands = {
  'acp.ts': 'moves to plugins/acp (plugin-first-cli transports batch)',
  'activity.ts': 'moves to plugins/activity (plugin-first-cli streams batch)',
  'assist.ts': 'moves to plugins/assist (plugin-first-cli relay/assist/pairing batch)',
  'chat.ts': 'keep: interactive turn loop (`mao chat`) is a REPL-family entry',
  'checkpoints.ts': 'moves to plugins/checkpoints (plugin-first-cli workspaces batch)',
  'completion-scripts.ts': 'keep: installs shell completion',
  'completions.ts': 'keep: shell completion needs the command tree it completes',
  'compute.ts': 'moves to plugins/compute (plugin-first-cli fleet/compute batch)',
  'config.ts': 'moves to plugins/config (plugin-first-cli config batch)',
  'decisions.ts': 'deletes with the C4 delete batch: one operation plus an exposure render',
  'drafts.ts': 'moves to plugins/drafts (plugin-first-cli streams batch)',
  'drop.ts': 'moves to plugins/drop (plugin-first-cli artifacts batch)',
  'federation.ts': 'moves to plugins/federation (plugin-first-cli federation batch)',
  'fleet.ts': 'moves to plugins/fleet (plugin-first-cli fleet/compute batch)',
  'get-help.ts': 'moves to plugins/relay with pairing (plugin-first-cli relay/assist/pairing batch)',
  'guide.ts': 'keep: the guide is help text (`mao guide`)',
  'headless.ts': 'keep: `-p/--print` one-shot turn entry',
  'identity.ts': 'moves to plugins/federation (plugin-first-cli federation batch)',
  'inbox.ts': 'deletes with the C4 delete batch: one operation plus an exposure render',
  'join.ts': 'moves to plugins/pairing (plugin-first-cli relay/assist/pairing batch)',
  'lkg.ts': 'keep: last-known-good recovery must run without a kernel',
  'logs.ts': 'moves to plugins/processes (plugin-first-cli streams batch)',
  'mcp.ts': 'moves to plugins/mcp (plugin-first-cli transports batch)',
  'memory.ts': 'deletes with the C4 delete batch: one operation plus an exposure render',
  'ops.ts': 'keep: registry introspection (`mao ops *`)',
  'packs.ts': 'keep: pack management is plugin management',
  'page.ts': 'moves to plugins/webmcp (plugin-first-cli transports batch)',
  'plugins.ts': 'keep: plugin management',
  'portals.ts': 'moves to plugins/portals (plugin-first-cli workspaces batch)',
  'processes.ts': 'moves to plugins/processes (plugin-first-cli streams batch)',
  'relay.ts': 'moves to plugins/relay (plugin-first-cli relay/assist/pairing batch)',
  'repl.ts': 'keep: the REPL entry',
  'review.ts': 'deletes with the C4 delete batch: reviews and envelopes become exposure renders',
  'runs.ts': 'moves to plugins/runs (plugin-first-cli streams batch)',
  'secrets.ts': 'keep `mao secrets set` (runtime operation, hidden stdin); `secrets` and `secrets remove` delete in C4',
  'serve-install.ts': 'keep: `mao serve install` writes the service unit',
  'serve.ts': 'keep: `mao serve` entry',
  'servers.ts': 'moves to plugins/server-clients (plugin-first-cli server-clients batch)',
  'sessions.ts': 'deletes `sessions enable` in C4; the rest moves with the sessions batch',
  'setup-web.ts': 'keep: web setup runs before plugin loading',
  'setup.ts': 'keep: guided onboarding runs before any plugin',
  'skills.ts': 'deletes `skills show` in C4: one operation plus an exposure render',
  'status.ts': 'keep: runtime.info is the runtime core, not a plugin',
  'tests.ts': 'moves to plugins/fleet (plugin-first-cli fleet/compute batch)',
  'thread-messages.ts': 'moves to plugins/threads (plugin-first-cli threads + agent-loop batch)',
  'threads.ts': 'moves to plugins/threads (plugin-first-cli threads + agent-loop batch)',
  'tools.ts': 'keep: the generic any-operation call (`mao tool`)',
  'trust.ts': 'keep: trust gates plugin loading itself',
  'tui.ts': 'keep: the TUI entry',
  'upgrade.ts': 'keep: upgrade must run without a kernel',
  'usage.ts': 'moves to plugins/observability (plugin-first-cli observability batch)',
  'wake.ts': 'moves to plugins/triggers (plugin-first-cli streams batch)',
  'worker.ts': 'moves to plugins/compute (plugin-first-cli fleet/compute batch)',
  'workspaces.ts': 'moves to plugins/workspace-jj (plugin-first-cli workspaces batch)',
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
      for (const [file, reason] of Object.entries(coreCommands)) assert.isAbove(reason.trim().length, 0, `${file} needs a reason`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
