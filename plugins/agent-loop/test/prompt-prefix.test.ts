import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect } from 'effect'
import type { MemoryPrompt } from '../src/memory.ts'
import { PromptPrefix } from '../src/prompt-prefix.ts'

const digest = (text: string): MemoryPrompt => ({ text, notes: 1, bytes: text.length, truncated: false })

/** A prefix cache whose reads are counted, so a cache hit is visible as a read that did not happen. */
const counter = (prefixes: ReturnType<typeof PromptPrefix.frozen>) => {
  let reads = 0
  return {
    reads: () => reads,
    memory: (input: { readonly threadId: string; readonly agentId?: string; readonly epoch?: number; readonly role?: string | undefined }) =>
      Effect.runSync(
        prefixes.memory({
          threadId: input.threadId,
          agentId: input.agentId ?? 'agent',
          epoch: input.epoch ?? 0,
          role: input.role,
          read: Effect.sync(() => {
            reads++
            return digest(input.threadId)
          }),
        }),
      ),
  }
}

describe('frozen prompt prefixes', () => {
  it.effect('a thread and its compaction epoch are read once, and again after a compaction', () =>
    Effect.sync(() => {
      const prefixes = counter(PromptPrefix.frozen())
      assert.strictEqual(prefixes.memory({ threadId: 'a' })?.text, 'a')
      assert.strictEqual(prefixes.memory({ threadId: 'a' })?.text, 'a')
      assert.strictEqual(prefixes.reads(), 1)
      prefixes.memory({ threadId: 'a', epoch: 7 })
      assert.strictEqual(prefixes.reads(), 2)
    }),
  )

  it.effect('a role change on the same thread and epoch reads the digest again, so switching preset reloads it', () =>
    Effect.sync(() => {
      const prefixes = counter(PromptPrefix.frozen())
      prefixes.memory({ threadId: 'a', role: 'scribe' })
      prefixes.memory({ threadId: 'a', role: 'scribe' })
      assert.strictEqual(prefixes.reads(), 1)
      prefixes.memory({ threadId: 'a', role: 'reviewer' })
      assert.strictEqual(prefixes.reads(), 2)
      prefixes.memory({ threadId: 'a' })
      assert.strictEqual(prefixes.reads(), 3, 'the shared digest is its own entry')
      prefixes.memory({ threadId: 'a', role: 'scribe' })
      assert.strictEqual(prefixes.reads(), 3, "and each role's entry is reused")
    }),
  )

  it.effect('keeps at most `capacity` threads, dropping the one prompted longest ago', () =>
    Effect.sync(() => {
      const prefixes = counter(PromptPrefix.frozen({ capacity: 2 }))
      prefixes.memory({ threadId: 'a' })
      prefixes.memory({ threadId: 'b' })
      // A hit moves `a` to the end, so `b` is the one that falls out.
      prefixes.memory({ threadId: 'a' })
      prefixes.memory({ threadId: 'c' })
      assert.strictEqual(prefixes.reads(), 3)
      prefixes.memory({ threadId: 'a' })
      assert.strictEqual(prefixes.reads(), 3)
      prefixes.memory({ threadId: 'b' })
      assert.strictEqual(prefixes.reads(), 4)
    }),
  )
})

describe('the Windows host block', () => {
  /** This process's host, reporting `platform` and the shell `NOTRECODE_SHELL` names. */
  const hostOn = (platform: string, shell: string) =>
    Effect.gen(function* () {
      const host = yield* Host

      return { ...host, platform, env: Effect.succeed({ NOTRECODE_SHELL: shell }) }
    })

  it.effect('tells a model on Windows which shell its commands run in, and says nothing elsewhere', () =>
    Effect.gen(function* () {
      const block = (platform: string, shell: string) =>
        Effect.flatMap(hostOn(platform, shell), host => PromptPrefix.windowsHostBlock.pipe(Effect.provideService(Host, host)))
      assert.isUndefined(yield* block('linux', '/bin/bash'))
      assert.isUndefined(yield* block('darwin', '/bin/zsh'))
      assert.include(yield* block('win32', 'C:\\Program Files\\Git\\bin\\bash.exe'), 'Git Bash')
      assert.include(yield* block('win32', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'), 'PowerShell, not a POSIX shell')
      assert.include(yield* block('win32', 'C:\\Windows\\System32\\cmd.exe'), 'cmd.exe, not a POSIX shell')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
