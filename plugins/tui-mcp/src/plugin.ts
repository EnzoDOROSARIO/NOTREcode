import { contribute, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { makeTuiChannel } from './channel.ts'
import { operations, TuiMcpOptions, TuiUnavailable, tuiPairOp } from './contracts.ts'

/**
 * The server half of the terminal channel: the lease a running `mao tui` opens on its own authenticated connection. The
 * terminal half — the action registry, the poll loop and the frame it answers with — lives in `apps/tui`, so this plugin
 * costs a call it never gets when no terminal is open.
 */
export const makeTuiMcpPlugin = (options: TuiMcpOptions = {}) =>
  definePlugin({
    id: 'tui',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(TuiMcpOptions)(options)
      const channel = makeTuiChannel()
      const pairing = settings.pairing ?? true
      return [
        contribute(tuiPairOp).impl({
          name: 'pairing',
          run: input =>
            pairing
              ? channel.pair(input)
              : Effect.fail(
                  new TuiUnavailable({
                    message: 'Pairing a terminal is off for this installation.',
                    hint: 'Turn it on with `mao config set plugins.builtin.tui.config.pairing true`.',
                  }),
                ),
        }),
      ]
    }),
  })

export const tuiMcpPlugin = makeTuiMcpPlugin()
