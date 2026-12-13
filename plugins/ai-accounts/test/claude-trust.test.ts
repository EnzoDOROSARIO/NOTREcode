import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { Effect, FileSystem, Path } from 'effect'
import { accountsAdd } from '../src/contracts.ts'
import { accountsKernel, withEnv } from './harness.ts'

/**
 * A Claude account's profile is its own CLAUDE_CONFIG_DIR, so without this a folder the person trusts in their own
 * Claude is untrusted for every `claude -p` turn, which then ignores that folder's `.claude/settings.json` permissions
 * ("Ignoring 1 permissions.allow entry … this workspace has not been trusted").
 */
describe('a Claude account profile before a local turn', () => {
  it.live('trusts the folders the person trusts in their own Claude, and keeps everything else of the profile', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { kernel, profilesRoot } = yield* accountsKernel()
      const own = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-own-claude-' })
      yield* fs.writeFileString(
        path.join(own, '.claude.json'),
        JSON.stringify({
          oauthAccount: { emailAddress: 'never-copied' },
          projects: { '/work/trusted': { hasTrustDialogAccepted: true }, '/work/declined': { hasTrustDialogAccepted: false } },
        }),
      )
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      const profile = path.join(profilesRoot, 'claude', 'cc-a', '.claude.json')
      yield* fs.makeDirectory(path.dirname(profile), { recursive: true })
      yield* fs.writeFileString(profile, JSON.stringify({ numStartups: 3, projects: { '/work/trusted': { allowedTools: ['Bash'] } } }))

      yield* kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [] }).pipe(withEnv({ CLAUDE_CONFIG_DIR: own }))

      assert.deepStrictEqual(JSON.parse(yield* fs.readFileString(profile)), {
        numStartups: 3,
        projects: { '/work/trusted': { allowedTools: ['Bash'], hasTrustDialogAccepted: true } },
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
