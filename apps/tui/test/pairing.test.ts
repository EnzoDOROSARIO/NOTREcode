import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { tuiPairOp } from '@maocode/tui-mcp/contracts'
import { Effect, FileSystem, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome } from './harness.ts'

/**
 * The terminal pairs itself: a running `mao tui` opens a lease on its own connection, shows its id in the status line,
 * replaces it after a plugin generation, and revokes it with one key. Every claim is asked of the kernel too — a lease
 * the terminal replaced or revoked is gone for good.
 */

/** A plugin file a person drops into the installation's directory: nothing but the public API, so it loads as a generation. */
const droppedPlugin = `import { defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'

const ping = defineOperation({ id: 'demo.ping', kind: 'query', description: 'Pings.', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: 'demo-dropped',
  version: '1.0.0',
  operations: [ping],
  setup: Effect.succeed([]),
})
`

describe('the terminal pairing', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'shows its lease in the status line, replaces it after a plugin generation, and revokes it from the palette',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = localConnection({ home, project: null, pluginLoad: 'watch', capabilities: [] })
          yield* Effect.addFinalizer(() => connection.close)

          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: 'none', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)

          const paired = yield* frames.until(seen => seen.model.connection === 'ready' && seen.model.pairing !== null)
          const lease = paired.model.pairing
          if (lease === null) return yield* Effect.die('the terminal paired a lease it did not show')
          assert.match(lease.id, /^[a-f0-9-]{36}$/u, 'a random id, never a pid, a tty or a port')
          // The frame masks the random part so a capture stays reproducible; the model holds the id a caller has to name.
          assert.include(paired.text, 'pair <lease>', 'the status line shows the lease the caller names')
          // The expiry itself is the kernel's clock (`plugins/tui-mcp/test/pairing.test.ts`); here it must at least be
          // a real end, so the status line is never a lease without one.
          assert.isAbove(lease.expiresAt, 0)

          // A new plugin generation ends every lease, and the terminal pairs again under the new one.
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const plugins = path.join(home, 'plugins')
          yield* fs.makeDirectory(plugins, { recursive: true })
          yield* fs.writeFileString(path.join(plugins, 'demo.plugin.ts'), droppedPlugin)
          // The plugin host loads a real module: give the generation its own window, well past a frame's eight seconds.
          const again = yield* frames.until(seen => seen.model.pairing !== null && seen.model.pairing.id !== lease.id, { timeoutMs: 25_000 })
          const second = again.model.pairing
          if (second === null) return yield* Effect.die('no lease after the generation')
          assert.notStrictEqual(second.id, lease.id, 'a generation is a new lease, never the old one resumed')
          assert.include(again.text, 'pair <lease>', 'the chip shows the new lease alone')
          const stale = yield* Effect.flip(connection.invoke(tuiPairOp, { _tag: 'Close', pairing: lease.id }))
          assert.include(stale.message, 'missing, revoked, expired')

          // Revoking is the person's: the palette row, and nothing a paired agent can run, ends the lease.
          yield* term.press('ctrl+p')
          const listed = yield* frames.until(seen => seen.text.includes('Revoke the terminal pairing'))
          assert.strictEqual(listed.model.pairing?.id, second.id)
          yield* term.type('revoke')
          yield* term.press('return')
          const revoked = yield* frames.until(seen => seen.model.pairing === null && seen.model.notice === 'pairing revoked')
          assert.notInclude(revoked.text, 'pair <lease>', 'the chip leaves with the lease')
          const gone = yield* Effect.flip(connection.invoke(tuiPairOp, { _tag: 'Close', pairing: second.id }))
          assert.include(gone.message, 'missing, revoked, expired')
        }).pipe(Effect.scoped),
      // The plugin host watches a directory and loads a real module, and the runtime boots once: the wait is on the
      // generation and the frame, never on a sleep.
      30_000,
    )
  })
})
