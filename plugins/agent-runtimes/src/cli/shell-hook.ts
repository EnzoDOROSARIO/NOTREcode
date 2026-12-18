import { Caller, defineCliCommand, Output, readInput } from '@notrecode/cli-plugin'
import { shellGuard } from '@notrecode/tools-core/contracts'
import { Effect, Schema } from 'effect'
import { runShellHook } from '../shell-hook.ts'

/**
 * `notre agent-runtimes shell-hook`: the PreToolUse / PostToolUse hook a Claude Code or Codex session that notrecode
 * launched runs for each Bash call (`McpGatewayServer.shellHook`). It reads the hook's JSON on stdin and asks
 * `shell.guard`, so the session's own shell meets the guards `shell.run` meets; a refusal prints the deny both CLIs read.
 */
const hook = Effect.fn('agent-runtimes shell-hook')(function* () {
  const caller = yield* Caller
  const out = yield* Output
  const stdin = yield* readInput('-').pipe(Effect.orElseSucceed(() => ''))
  const printed = yield* runShellHook(stdin, {
    guard: input => caller.invoke(shellGuard, input),
    explain: error => ({ message: error.message, hint: error.hint }),
  })
  if (printed !== undefined) yield* out.line(printed)
})

export const shellHookCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({}),
  run: () => hook(),
})
