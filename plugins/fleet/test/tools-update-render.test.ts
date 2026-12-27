import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { fleetToolsUpdate } from '../src/contracts.ts'
import { toolsUpdateRender } from '../src/tools-render.ts'

/**
 * Recorded CLI output (golden rule 9) for `notre fleet tools-update`: the same render declaration and rendering function the
 * generated command uses, over an invented machine, written to `plugins/fleet/artifacts/tools-update-cli.txt` only with
 * NOTRECODE_SCREENSHOTS=1 and compared with the committed copy otherwise.
 */
const planId = '3f9a2c7d1e4b6085'
const rawPlan = {
  host: 'box-1',
  name: 'box-1',
  checkedAt: 1_796_490_000_000,
  steps: [
    {
      tool: 'jj',
      command: 'cargo install --locked jj-cli@0.48.0',
      by: 'notrecode',
      manager: 'cargo',
      to: '0.48.0',
      undo: 'cargo install --locked jj-cli@0.47.1',
      needsBytes: 1,
      note: '',
      from: '0.47.1',
      rule: '0.40.0 or newer works; raised to what box-2 has',
    },
    {
      tool: 'node',
      command: "nix profile upgrade 'nixpkgs#nodejs_24'",
      by: 'person',
      manager: 'nix',
      to: '24.22.3',
      undo: null,
      needsBytes: 0,
      note: 'Nix owns this copy; change it where Nix is configured.',
      from: '24.12.0',
      rule: '24.12.0 or newer works; raised to what box-2 has',
    },
  ],
  blocked: null,
  busy: null,
}

const decodeOutput = Schema.decodeUnknownSync(fleetToolsUpdate.output)

const printed = (output: typeof fleetToolsUpdate.output.Type, input: typeof fleetToolsUpdate.input.Type) => {
  const rendered = renderOutput({ spec: toolsUpdateRender, output, input })
  return (rendered?.lines ?? []).map(line => (line.status ? `! ${line.text}` : line.text)).join('\n')
}

const record = (text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.resolve(import.meta.dirname, '..', 'artifacts', 'tools-update-cli.txt')
    const enabled = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_SCREENSHOTS')).pipe(Effect.orElseSucceed(() => Option.none())))
    if (enabled === '1') return yield* fs.writeFileString(file, text)
    const committed = yield* fs.readFileString(file)
    assert.strictEqual(text, committed, 'the committed recording matches what the command prints; refresh it with NOTRECODE_SCREENSHOTS=1')
  })

describe('fleet tools-update CLI rendering', () => {
  it.effect('prints the plan and its approval through the exposure declaration, matching the committed recording', () =>
    Effect.gen(function* () {
      const preview = decodeOutput({
        planId,
        started: false,
        machines: [rawPlan],
        summary: `would update 1 tool on 1 machine (box-1: jj 0.47.1 → 0.48.0). Nothing was changed; approve with ${planId}`,
      })
      const approved = decodeOutput({
        planId,
        started: true,
        machines: [rawPlan],
        summary: 'updating 1 tool on 1 machine (box-1: jj 0.47.1 → 0.48.0)',
      })
      const session = [
        ['notre fleet tools-update --host box-1', printed(preview, { host: 'box-1' })],
        [`notre fleet tools-update --host box-1 --approve ${planId}`, printed(approved, { host: 'box-1', approve: planId })],
      ]
        .map(([command, text]) => `$ ${command}\n${text}`)
        .join('\n\n')
      yield* record(`${session}\n`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
