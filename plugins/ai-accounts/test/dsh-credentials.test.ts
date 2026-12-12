import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, layer } from '@effect/vitest'
import { Effect, FileSystem, Option, Redacted } from 'effect'
import { dshCredentialsBackend } from '../src/dsh-credentials.ts'

/** Stand-ins for what DSH keeps: a key under `refs`, and OAuth state under `records` that must never be read. */
const key = 'sk-dsh-ref-never-printed-71c2'
const oauth = 'gho-records-never-read-9f30'

describe('the DSH credentials backend', () =>
  layer(NodeServices.layer)(it => {
    it.effect('answers a secret:NAME from DSH refs only, as a Redacted value, and lists only those names', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-credentials-' })
        const file = `${root}/.credentials.yaml`
        yield* fs.writeFileString(
          file,
          `version: 1\nrecords:\n  copilot:\n    kind: oauth\n    payload:\n      access: ${oauth}\nrefs:\n  OPENCODE_GO_MATHIAS_API_KEY: ${key}\n  EMPTY_ONE: ""\n`,
        )
        const backend = dshCredentialsBackend({ dshHome: root, vibeHome: null, commandCodeHome: null, fs })
        assert.strictEqual((yield* backend.probe).state, 'ready')
        const found = yield* backend.get('OPENCODE_GO_MATHIAS_API_KEY')
        assert.strictEqual(Option.map(found, Redacted.value).pipe(Option.getOrNull), key)
        assert.notInclude(String(Option.getOrNull(found)), key)
        assert.isTrue(Option.isNone(yield* backend.get('copilot')))
        assert.isTrue(Option.isNone(yield* backend.get('EMPTY_ONE')))
        assert.deepStrictEqual(yield* backend.names, ['OPENCODE_GO_MATHIAS_API_KEY'])
        assert.isUndefined(backend.set)
        assert.isUndefined(backend.remove)
      }),
    )

    it.effect('no DSH file is an empty store, reported missing; a file that is not DSH credentials fails with a next step', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-credentials-' })
        const absent = dshCredentialsBackend({ dshHome: `${root}/none`, vibeHome: null, commandCodeHome: null, fs })
        assert.strictEqual((yield* absent.probe).state, 'missing')
        assert.deepStrictEqual(yield* absent.names, [])
        yield* fs.writeFileString(`${root}/.credentials.yaml`, 'refs: [not, a, map]\n')
        const broken = yield* Effect.flip(dshCredentialsBackend({ dshHome: root, vibeHome: null, commandCodeHome: null, fs }).names)
        assert.strictEqual(broken._tag, 'SecretBackendFailure')
        assert.include(broken.hint, 'notre secrets set')
      }),
    )
    it.effect('DSH_<ROW> answers the key DSH uses for a Copilot, Mistral or Command Code row, the way DSH finds it', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-rows-' })
        const copilotToken = 'ghu_copilot-never-printed-5d1e'
        const vibeKey = 'mistral-from-vibe-never-printed-08aa'
        const commandCodeKey = 'cc-from-cli-never-printed-41f7'
        const named = 'mistral-from-refs-never-printed-77b0'
        const hex = [...new TextEncoder().encode('github-copilot_work')].map(byte => byte.toString(16).padStart(2, '0')).join('')
        yield* fs.makeDirectory(`${root}/dsh/plugins/ai-accounts`, { recursive: true })
        yield* fs.makeDirectory(`${root}/vibe`)
        yield* fs.makeDirectory(`${root}/commandcode`)
        yield* fs.writeFileString(
          `${root}/dsh/.credentials.yaml`,
          `version: 1\nrecords:\n  ai-accounts/github-copilot-${hex}:\n    kind: grant\n    payload:\n      type: oauth\n      access: ${oauth}\n      refresh: ${copilotToken}\nrefs:\n  MISTRAL_TEAM_KEY: ${named}\n`,
        )
        yield* fs.writeFileString(
          `${root}/dsh/plugins/ai-accounts/accounts.json`,
          JSON.stringify({
            accounts: [
              { instanceId: 'github-copilot_work', kind: 'github-copilot' },
              { instanceId: 'mistral_work_858b', kind: 'mistral', apiKeyEnv: '', authSource: 'cli' },
              { instanceId: 'mistral_team', kind: 'mistral', apiKeyEnv: 'MISTRAL_TEAM_KEY' },
              { instanceId: 'mistral_ref_only', kind: 'mistral', apiKeyEnv: 'MISSING', authSource: 'reference' },
              { instanceId: 'commandcode_work', kind: 'commandcode', apiKeyEnv: '' },
              { instanceId: 'claude_work', kind: 'claude', homePath: '~/.claude' },
            ],
          }),
        )
        yield* fs.writeFileString(`${root}/vibe/.env`, `# vibe\nMISTRAL_API_KEY="${vibeKey}"\n`)
        yield* fs.writeFileString(`${root}/commandcode/auth.json`, JSON.stringify({ apiKey: commandCodeKey, userName: 'me' }))
        const backend = dshCredentialsBackend({ dshHome: `${root}/dsh`, vibeHome: `${root}/vibe`, commandCodeHome: `${root}/commandcode`, fs })
        const value = (alias: string) => Effect.map(backend.get(alias), found => Option.getOrNull(Option.map(found, Redacted.value)))
        assert.strictEqual(yield* value('DSH_GITHUB_COPILOT_WORK'), copilotToken)
        assert.strictEqual(yield* value('DSH_MISTRAL_WORK_858B'), vibeKey)
        assert.strictEqual(yield* value('DSH_MISTRAL_TEAM'), named)
        assert.isNull(yield* value('DSH_MISTRAL_REF_ONLY'))
        assert.strictEqual(yield* value('DSH_COMMANDCODE_WORK'), commandCodeKey)
        assert.isNull(yield* value('DSH_CLAUDE_WORK'))
        const names = yield* backend.names
        assert.includeMembers([...names], ['MISTRAL_TEAM_KEY', 'DSH_GITHUB_COPILOT_WORK', 'DSH_MISTRAL_WORK_858B', 'DSH_MISTRAL_TEAM', 'DSH_COMMANDCODE_WORK'])
        assert.notInclude(names.join(' '), 'DSH_MISTRAL_REF_ONLY')
        for (const secret of [copilotToken, vibeKey, commandCodeKey, named, oauth]) assert.notInclude(names.join(' '), secret)
      }),
    )
  }))
