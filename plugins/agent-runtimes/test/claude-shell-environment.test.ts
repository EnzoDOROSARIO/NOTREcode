import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ClaudeShellEnvironment } from '../src/claude-shell-environment.ts'
import { spawnEnvironment } from '../src/process.ts'

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-claude-shell-' })

  return { fs, path, home }
})

describe('the shell script a local Claude Code turn starts with', () => {
  it.effect('is written once, named by CLAUDE_ENV_FILE, and put back when something altered it', () =>
    Effect.gen(function* () {
      const { fs, path, home } = yield* scratch
      const file = path.join(home, 'shell', 'claude-env.sh')
      assert.deepStrictEqual(yield* ClaudeShellEnvironment.prepare({ fs, path, home }), { args: [], environment: { CLAUDE_ENV_FILE: file } })
      const written = yield* fs.readFileString(file)
      assert.include(written, 'setopt NO_NOMATCH')

      yield* fs.writeFileString(file, 'exit 1\n')
      yield* ClaudeShellEnvironment.prepare({ fs, path, home })
      assert.strictEqual(yield* fs.readFileString(file), written)
      assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(file)), ['claude-env.sh'], 'the staging folder is gone')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('names no file when it cannot be written, so the CLI is never given a path it cannot read', () =>
    Effect.gen(function* () {
      const { fs, path, home } = yield* scratch
      const blocked = path.join(home, 'a-file')
      yield* fs.writeFileString(blocked, '')
      assert.deepStrictEqual(yield* ClaudeShellEnvironment.prepare({ fs, path, home: blocked }), { args: [], environment: {} })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('gives way to a CLAUDE_ENV_FILE the person set', () => {
    const launch = (terminal: Readonly<Record<string, string>>) =>
      spawnEnvironment({ protocol: { CLAUDE_ENV_FILE: '/home/shell/claude-env.sh' }, environment: {}, profile: {}, terminal, gateway: {} })
    assert.deepStrictEqual(launch({}), { CLAUDE_ENV_FILE: '/home/shell/claude-env.sh' })
    assert.deepStrictEqual(launch({ CLAUDE_ENV_FILE: '/mine.sh' }), { CLAUDE_ENV_FILE: '/mine.sh' })
  })
})
