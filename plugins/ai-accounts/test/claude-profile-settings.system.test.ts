import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { accountsAdd } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * The allow-list a Claude turn hands its CLI lives in the account's own profile — the `CLAUDE_CONFIG_DIR` that account's
 * turns run in, under this plugin's `profilesRoot` — and never in the person's own `~/.claude`. Writing the owner's file
 * would change how their own Claude behaves outside notrecode, which nothing asks for: `prepareLease` writes only a
 * profile it owns, for a claude account, on this machine.
 */
const allowed = ['claude-opus-5-6', 'claude-haiku-5-5']

const Settings = Schema.Record(Schema.String, Schema.Json)
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Settings))

describe('the model allow-list written into a Claude profile', () => {
  it.live(
    'lands in the managed profile the turn leases, and leaves the owner’s own ~/.claude alone',
    () =>
      Effect.gen(function* () {
        const { kernel, profilesRoot } = yield* accountsKernel({
          accounts: { cli: { claude: { binary: '/nonexistent/claude', only: allowed } }, probeOnSelect: false },
        })
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const own = path.join(process.env.HOME ?? '', '.claude', 'settings.json')
        const ownBefore = Option.getOrNull(yield* Effect.option(fs.readFileString(own)))
        yield* kernel.invoke(accountsAdd, { id: 'claude-1', kind: 'claude' })

        const lease = yield* kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], model: 'claude-opus-5-6' })
        assert.strictEqual(lease.account, 'claude-1')
        const profileDir = path.join(profilesRoot, 'claude', 'claude-1')
        assert.strictEqual(lease.environment['CLAUDE_CONFIG_DIR'], profileDir, 'the profile the turn runs in is the one we wrote')

        assert.deepStrictEqual(decode(yield* fs.readFileString(path.join(profileDir, 'settings.json'))), {
          availableModels: allowed,
          enforceAvailableModels: true,
        })
        // The person's own Claude settings are theirs: same bytes before and after (or still absent).
        assert.strictEqual(Option.getOrNull(yield* Effect.option(fs.readFileString(own))), ownBefore, 'nothing is written into the owner’s own ~/.claude')
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
