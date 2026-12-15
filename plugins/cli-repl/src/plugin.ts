import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'

/**
 * The REPL contributes nothing to the kernel: it is a terminal surface over agent-loop, threads and runs. The plugin is
 * what the profile switches, so `notre plugins disable cli-repl` takes the REPL away and leaves every other surface.
 */
export const cliReplPlugin = definePlugin({
  id: 'cli-repl',
  version: '0.1.0',
  setup: Effect.succeed([]),
})
