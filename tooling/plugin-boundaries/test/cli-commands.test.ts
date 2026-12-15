import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { CliCommands, type OffendingCommand } from '../cli-commands.ts'

/** A command module of `apps/cli/src/commands`, named the way the check reads it. */
const command = (name: string, lines: ReadonlyArray<string>) => ({ path: `commands/${name}`, text: lines.join('\n') })

const entry = (file: string, plugin: string): OffendingCommand => ({ command: `commands/${file}`, plugin, split: false })

describe('cli commands', () => {
  it('reports a module that imports one plugin through any subpath whatever CLI-core module it also imports, and each plugin of a module that imports several', () => {
    const offenders = CliCommands.offenders({
      plugins: new Set(['@notrecode/drafts', '@notrecode/runs', '@notrecode/triggers', '@notrecode/host']),
      files: [
        // One plugin, nothing else: this command belongs in the plugin.
        command('a.ts', ["import { draftsGet } from '@notrecode/drafts/contracts'"]),
        // One plugin plus the CLI's own wiring: a command that boots the kernel is the CLI's business.
        command('b.ts', ["import { draftsGet } from '@notrecode/drafts/contracts'", "import type { CliRequirements } from '../runtime.ts'"]),
        // Two plugins: folding either one in would leave the other imported from the CLI.
        command('c.ts', ["import { draftsGet } from '@notrecode/drafts/contracts'", "import { runsGet } from '@notrecode/runs/contracts'"]),
        // A package library is not a plugin: no plugin's operations are imported at all.
        command('d.ts', ["import { codec } from '@notrecode/runtime-contracts'"]),
        // A CLI-core command may import one plugin: moving `lkg` into a plugin would move the installation's own.
        command('lkg.ts', ["import { hostInstall } from '@notrecode/host/contracts'"]),
        // Outside commands/, through a dynamic import of an implementation subpath: still the plugin's code (repl-loop.ts).
        { path: 'repl-loop.ts', text: "const later = () => import('@notrecode/triggers/cli/supervise')" },
      ],
    })
    assert.deepStrictEqual(offenders.map(CliCommands.describe), [
      'commands/a.ts imports @notrecode/drafts: a module outside the CLI core belongs in the plugin (A1)',
      'commands/b.ts imports @notrecode/drafts: a module outside the CLI core belongs in the plugin (A1)',
      'commands/c.ts imports @notrecode/drafts beside another plugin’s: split it so each part moves into its plugin (A1)',
      'commands/c.ts imports @notrecode/runs beside another plugin’s: split it so each part moves into its plugin (A1)',
      'repl-loop.ts imports @notrecode/triggers: a module outside the CLI core belongs in the plugin (A1)',
    ])
  })

  it('names every reviewed CLI-core module with a reason, so an exemption is argued and not assumed', () => {
    const core = CliCommands.core
    assert.isAbove(core.length, 5, 'the allowlist names the CLI-core modules a command may import')
    for (const entry of core) assert.isAbove(entry.reason.trim().length, 20, `${entry.module} carries a reason`)
    const modules = core.map(entry => entry.module)
    assert.includeMembers(modules, ['runtime.ts', 'served.ts', 'commands/lkg.ts'])
  })

  it('fails only on an offender the ratchet file does not list, and reports a listed row that stopped offending', () => {
    const found = [entry('a.ts', '@notrecode/drafts'), entry('b.ts', '@notrecode/runs')]
    const ratchet = [entry('a.ts', '@notrecode/drafts')]
    assert.deepStrictEqual(CliCommands.unlisted({ found, ratchet }), [entry('b.ts', '@notrecode/runs')])
    assert.deepStrictEqual(CliCommands.stale({ found, ratchet: [...ratchet, entry('gone.ts', '@notrecode/wake')] }), [entry('gone.ts', '@notrecode/wake')])
    assert.deepStrictEqual(CliCommands.unlisted({ found: ratchet, ratchet }), [], 'a listed offender stays green until it is fixed')
  })

  // reason: reads every command module of apps/cli/src/commands, which a loaded machine slows further
  it.effect(
    'every command module that imports only one plugin’s operations is in the ratchet, which may only shrink',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
        const { offenders: ratchet } = yield* fs
          .readFileString(path.join(root, 'tooling/plugin-boundaries/cli-commands.json'))
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(CliCommands.ratchetFromJson)))
        const files = yield* CliCommands.sources(root)
        // A scan that read nothing would pass whichever way the commands import: say what it covered.
        assert.isAbove(files.length, 100, 'the scan reads every module of the CLI')
        const found = CliCommands.offenders({ files, plugins: yield* CliCommands.plugins(root) })
        assert.deepStrictEqual(
          CliCommands.unlisted({ found, ratchet }).map(CliCommands.describe),
          [],
          'a CLI module outside the core that imports a plugin belongs in the plugin (A1)',
        )
        assert.deepStrictEqual(
          CliCommands.stale({ found, ratchet }).map(CliCommands.describe),
          [],
          'a row the ratchet file lists no longer offends: drop it with `node tooling/plugin-boundaries/cli-commands.ts --write`',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
