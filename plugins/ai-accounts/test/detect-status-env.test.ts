import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { accountsAdd, accountsAdopt, accountsStatus } from '../src/contracts.ts'
import { accountsKernel, fakeCli, scratch, withEnv } from './harness.ts'

/** A temp HOME holding the `~/.claude` directory `claude` creates when it signs in; nothing in it is read. */
const fakeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const where = yield* scratch
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-home-' })
  yield* fs.makeDirectory(path.join(home, '.claude'), { recursive: true })

  return { home, fakeCliPath: where.fakeCli }
}).pipe(Effect.provide(NodeServices.layer))

/**
 * plans/17 ON1: "An adopted Claude Code login on macOS stays signed in because the CLI runs without
 * `CLAUDE_CONFIG_DIR` (its keychain entry is keyed by it)". The fake CLI (`fixtures/fake-cli.mjs`) only knows which
 * profile it serves through the profile variable, so its answer says whether the read moved the CLI's home: it signs in
 * for a profile directory it was given, and answers signed out when it was given none.
 */
describe('accounts.status on the default profile', () => {
  it.effect('runs the CLI on its own home: no CLAUDE_CONFIG_DIR, so a macOS keychain entry keyed by it still resolves', () =>
    Effect.gen(function* () {
      const { home, fakeCliPath } = yield* fakeHome
      yield* Effect.gen(function* () {
        // Both the CLI's own `~/.claude` and one profile notrecode owns sign in for this fake: only a read that moves the
        // CLI's home sees the first, so the pair separates "the profile variable reached the CLI" from "it did not".
        const { kernel } = yield* accountsKernel({ accounts: { cli: fakeCli(fakeCliPath, { '.claude': { loggedIn: true }, private: { loggedIn: true } }) } })
        const adopted = yield* kernel.invoke(accountsAdopt, { kinds: ['claude'] })
        assert.deepStrictEqual(adopted.adopted, [])
        assert.include(adopted.skipped[0]?.reason, 'signed out')

        // Explicitly attaching the default profile still checks the exact same keychain entry.
        yield* kernel.invoke(accountsAdd, { kind: 'claude', id: 'claude-default', profileDir: `${home}/.claude` })

        const status = yield* kernel.invoke(accountsStatus, { account: 'claude-default' })
        assert.strictEqual(status.state, 'unauthenticated', 'the CLI ran on its own profile: it was given no CLAUDE_CONFIG_DIR')

        // The same read on a profile notrecode created does pass the variable, and the fake signs in: the harness is live.
        const owned = yield* kernel.invoke(accountsAdd, { kind: 'claude', id: 'private' })
        assert.strictEqual((yield* kernel.invoke(accountsStatus, { account: owned.id })).state, 'authenticated')
      }).pipe(withEnv({ HOME: home }), Effect.provide(NodeServices.layer))
    }),
  )

  // Owner 2026-12-17: the server was started from a Claude Code session and inherited its CLAUDE_CONFIG_DIR, so the
  // adopted `~/.claude` login ran with CLAUDE_CONFIG_DIR=~/.claude, read a keychain item keyed by that path, and its card
  // stayed on "Sign in again" after a successful `claude auth login`.
  it.effect('an inherited CLAUDE_CONFIG_DIR names neither the default profile nor the variable its CLI gets', () =>
    Effect.gen(function* () {
      const { home, fakeCliPath } = yield* fakeHome
      yield* Effect.gen(function* () {
        const { kernel } = yield* accountsKernel({
          accounts: { cli: fakeCli(fakeCliPath, { '.claude': { loggedIn: true }, session: { loggedIn: true } }) },
        })
        yield* kernel.invoke(accountsAdd, { kind: 'claude', id: 'claude-default', profileDir: `${home}/.claude` })
        const status = yield* kernel.invoke(accountsStatus, { account: 'claude-default' })
        assert.strictEqual(status.state, 'unauthenticated', 'the CLI ran with CLAUDE_CONFIG_DIR unset, on its own keychain item')

        yield* (yield* FileSystem.FileSystem).makeDirectory(`${home}/session`, { recursive: true })
        yield* kernel.invoke(accountsAdd, { kind: 'claude', id: 'claude-session', profileDir: `${home}/session` })
        assert.strictEqual((yield* kernel.invoke(accountsStatus, { account: 'claude-session' })).state, 'authenticated')
      }).pipe(withEnv({ HOME: home, CLAUDE_CONFIG_DIR: `${home}/session` }), Effect.provide(NodeServices.layer))
    }),
  )
})
