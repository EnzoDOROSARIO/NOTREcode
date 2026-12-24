import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { ClaudeShellEnvironment } from '../src/claude-shell-environment.ts'

/** The shape refused about 3,700 times in a week: an unquoted `--include` pattern, then the rest of the line. */
const command = 'echo search --include=*.no-such-extension; echo after'

/** What a shell prints for a command line, then its exit code. */
const printed = Effect.fn('shell prints')(function* (shell: string, line: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return yield* spawner.string(ChildProcess.make('/bin/sh', ['-c', '"$1" -c "$2" 2>/dev/null; echo "exit $?"', 'sh', shell, line]))
})

describe('a pattern that matches no file in a Claude Code command', () => {
  it.live('reaches the command in zsh, which refuses the whole line without the script; other shells are unchanged', context =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-claude-shell-' })
      const { environment } = yield* ClaudeShellEnvironment.prepare({ fs, path, home })
      const script = (yield* fs.readFileString(environment['CLAUDE_ENV_FILE'] ?? '')).trim()
      const asWritten = 'search --include=*.no-such-extension\nafter\nexit 0\n'

      // Joined with `&&`, as the CLI does: a script that ended with another status would refuse every command.
      assert.strictEqual(yield* printed('/bin/sh', `${script} && ${command}`), asWritten)

      if ((yield* printed('zsh', 'exit 0')) !== 'exit 0\n') return context.skip('this host has no zsh')
      assert.strictEqual(yield* printed('zsh', command), 'exit 1\n', 'zsh alone runs neither command')
      assert.strictEqual(yield* printed('zsh', `${script} && ${command}`), asWritten)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
