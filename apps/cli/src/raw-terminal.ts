import { Effect, Layer } from 'effect'
import * as Terminal from 'effect/Terminal'

/**
 * The raw-mode terminal every full-screen surface draws on: Esc, Ctrl+C and Ctrl+D are keys the TUI handles, so their
 * input never ends on them (`NodeTerminal.make(() => false)`). It is deliberately not the entry's `terminal`
 * (`start.ts`), which serves prompts and does end input on Ctrl-C: merging the two would make a screen that reads Ctrl-C
 * quit the command instead (`cli.ts`, `commands/tui.ts`, `commands/replay.ts`, `shared-server/thin-tui.ts`).
 *
 * The platform module loads when this layer is built, not when the module is imported: `notre --help`, an `ops` call and
 * every command that paints nothing never pay for it.
 */
export const rawTerminal = Layer.effect(
  Terminal.Terminal,
  Effect.flatMap(
    Effect.promise(() => import('@effect/platform-node/NodeTerminal')),
    module => module.make(() => false),
  ),
)
