import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, layer } from '@effect/vitest'
import { layerNode } from '@maocode/host'
import { contribute, defineOperation, definePlugin, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { toolsExposed } from '@maocode/mcp/contracts'
import { Effect, Exit, FileSystem, Layer, Path, Ref, Schema } from 'effect'
import { dshAccountsImport } from '../src/contracts.ts'
import { dshCompatPlugin } from '../src/plugin.ts'

/**
 * DSH account metadata is identity and layout only: no key, no token, no `auth.json` content. This suite reads a scratch
 * `accounts.json` and attaches the homes it names to maocode accounts. The accounts and secrets operations the importer
 * calls are served here by this file's own implementations of their contracts, so the importer is exercised against that
 * seam; nothing here reads a real credential, starts a CLI or touches a live home.
 */

/** A value no output may contain: the stand-in for a key or a token DSH keeps out of reach. */
const planted = 'sk-planted-accounts-never-shown-8b21'

/** The aliases this installation holds, as `secrets.list` reports them: a name and whether it resolves. */
const heldAliases = ['MISTRAL_IMPORTED'] as const

const Account = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  displayName: Schema.String,
  host: Schema.String,
  profileDir: Schema.NullOr(Schema.String),
  secret: Schema.NullOr(Schema.String),
  provider: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  priority: Schema.Int,
  labels: Schema.Array(Schema.String),
  allowExtraUsage: Schema.Boolean,
  createdAt: Schema.Number,
})
type Account = typeof Account.Type

const demoAccountsList = defineOperation({
  id: 'accounts.list',
  kind: 'query',
  description: 'The stored accounts (this file’s own implementation of the seam the importer reads).',
  input: Schema.Struct({
    kind: Schema.optionalKey(Schema.String),
    host: Schema.optionalKey(Schema.String),
    enabled: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Array(Schema.Struct({ account: Account })),
})

const demoAccountsAdd = defineOperation({
  id: 'accounts.add',
  kind: 'mutation',
  description: 'Adds an account (this file’s own implementation of the seam the importer calls).',
  input: Schema.Struct({
    id: Schema.optionalKey(Schema.String),
    kind: Schema.String,
    displayName: Schema.optionalKey(Schema.String),
    host: Schema.optionalKey(Schema.String),
    profileDir: Schema.optionalKey(Schema.String),
    secret: Schema.optionalKey(Schema.String),
    provider: Schema.optionalKey(Schema.String),
    priority: Schema.optionalKey(Schema.Int),
    labels: Schema.optionalKey(Schema.Array(Schema.String)),
    allowExtraUsage: Schema.optionalKey(Schema.Boolean),
    enabled: Schema.optionalKey(Schema.Boolean),
  }),
  output: Account,
})

const demoAccountsRemove = defineOperation({
  id: 'accounts.remove',
  kind: 'mutation',
  description: 'Forgets an account (this file’s own implementation of the seam an imported account is removed with).',
  input: Schema.Struct({ account: Schema.String, confirm: Schema.Literal(true), deleteProfile: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({ account: Schema.String, profileDeleted: Schema.Boolean }),
})

const demoSecretsList = defineOperation({
  id: 'secrets.list',
  kind: 'query',
  description: 'Every secret alias this installation holds, names only (this file’s own implementation of the seam).',
  input: Schema.Struct({}),
  output: Schema.Struct({
    secrets: Schema.Array(Schema.Struct({ alias: Schema.String, state: Schema.Literals(['set', 'missing']), store: Schema.NullOr(Schema.String) })),
    problems: Schema.Array(Schema.Struct({ message: Schema.String, hint: Schema.String })),
  }),
})

/** An account the seams hold, and whether the store created its home (an attached home is never deleted). */
interface Stored {
  readonly account: Account
  readonly profileOwned: boolean
}

/**
 * The accounts and secrets servers, over a `Ref` the test reads: the operations the importer calls, implemented the way
 * their contracts say (`accounts.add` owns a home only when it created one, `accounts.remove` deletes only an owned one).
 */
const seams = () =>
  definePlugin({
    id: 'demo-seams',
    version: '1.0.0',
    operations: [demoAccountsList, demoAccountsAdd, demoAccountsRemove, demoSecretsList, toolsExposed],
    setup: Effect.gen(function* () {
      const stored = yield* Ref.make<ReadonlyArray<Stored>>([])
      let minted = 0
      const visible = (account: Account, input: { readonly kind?: string | undefined; readonly host?: string | undefined }) =>
        (input.kind === undefined || account.kind === input.kind) && (input.host === undefined || account.host === input.host)
      return [
        contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
        contribute(demoAccountsList).impl({
          name: 'demo',
          strength: 'default',
          run: input => Effect.map(Ref.get(stored), rows => rows.filter(row => visible(row.account, input)).map(row => ({ account: row.account }))),
        }),
        contribute(demoAccountsAdd).impl({
          name: 'demo',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const rows = yield* Ref.get(stored)
              if (input.id !== undefined && rows.some(row => row.account.id === input.id))
                // The real store refuses a taken id; this suite never asks for one (a defect if it does).
                return yield* Effect.die(`an account named ${input.id} already exists`)
              minted += 1
              const account: Account = {
                id: input.id ?? `${input.kind}-${minted}`,
                kind: input.kind,
                displayName: input.displayName ?? `${input.kind} ${minted}`,
                host: input.host ?? 'local',
                profileDir: input.profileDir ?? null,
                secret: input.secret ?? null,
                provider: input.provider ?? null,
                enabled: input.enabled ?? true,
                priority: input.priority ?? 0,
                labels: input.labels ?? [],
                allowExtraUsage: input.allowExtraUsage ?? false,
                createdAt: 1_767_000_000_000,
              }
              yield* Ref.update(stored, current => [...current, { account, profileOwned: input.kind !== 'api' && input.profileDir === undefined }])
              return account
            }),
        }),
        contribute(demoAccountsRemove).impl({
          name: 'demo',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const rows = yield* Ref.get(stored)
              const row = rows.find(each => each.account.id === input.account)
              if (row === undefined) return yield* Effect.die(`no account named ${input.account}`)
              yield* Ref.update(stored, current => current.filter(each => each.account.id !== input.account))
              // Only a home this store created is deleted: an attached one belongs to its CLI.
              return { account: input.account, profileDeleted: input.deleteProfile === true && row.profileOwned }
            }),
        }),
        contribute(demoSecretsList).impl({
          name: 'demo',
          strength: 'default',
          run: () =>
            Effect.succeed({
              secrets: heldAliases.map(alias => ({ alias, state: 'set' as const, store: 'env' })),
              problems: [],
            }),
        }),
      ]
    }),
  })

const platform = Layer.mergeAll(NodeServices.layer, layerNode)

const hex32 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

const row = (fields: Readonly<Record<string, string | boolean>>) => JSON.stringify(fields)

/**
 * One scratch installation: a DSH home whose store carries every row shape DSH writes (two Codex with a direct home and
 * an overlay, a managed private home, a shadow that was never materialized, two Claude, two keyed OpenCode Go, two
 * Copilot, Vibe, two Mistral, Command Code, an unsupported kind, a repeated row, an unusable slug), the homes it names,
 * and planted tokens in every file the importer must not read.
 */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-dsh-accounts-' }))
  const dshHome = path.join(root, 'dsh')
  const storeDirectory = path.join(dshHome, 'plugins', 'ai-accounts')
  const managed = path.join(storeDirectory, 'homes', `codex_work_${hex32}`)
  const directories = {
    managed,
    shared: path.join(root, 'codex-shared'),
    overShared: path.join(root, 'codex-shared-two'),
    shadow: path.join(root, 'codex-shadow'),
    claude: path.join(root, 'claude-work'),
    parked: path.join(root, 'claude-parked'),
    opencode: path.join(root, 'opencode-home'),
    copilot: path.join(root, 'copilot-home'),
    vibe: path.join(root, 'vibe-home'),
  }
  for (const directory of Object.values(directories)) yield* fs.makeDirectory(directory, { recursive: true })
  // A materialized Codex home owns a real `auth.json`; a token planted inside one must never be read or echoed.
  for (const directory of [managed, directories.shadow, directories.opencode])
    yield* fs.writeFileString(path.join(directory, 'auth.json'), `{"tokens":{"access_token":"${planted}"}}`)
  yield* fs.makeDirectory(storeDirectory, { recursive: true })
  const storeFile = path.join(storeDirectory, 'accounts.json')
  yield* fs.writeFileString(
    storeFile,
    `{
  "distribution": "sticky",
  "cooldownMs": 300000,
  "shadowRoot": "~/home/.codex-dshx",
  "accounts": [
    ${[
      row({
        instanceId: 'codex_personal',
        kind: 'codex',
        displayName: 'Codex personal',
        enabled: true,
        homePath: directories.shared,
        shadowHomePath: '',
        useExtraUsage: true,
      }),
      row({
        instanceId: 'codex_overlay',
        kind: 'codex',
        displayName: 'Codex work',
        enabled: true,
        homePath: directories.overShared,
        shadowHomePath: directories.shadow,
      }),
      row({ instanceId: `codex_work_${hex32}`, kind: 'codex', displayName: '', enabled: true, homePath: managed, shadowHomePath: managed }),
      row({
        instanceId: 'codex_ghost',
        kind: 'codex',
        displayName: 'Codex lost',
        enabled: true,
        homePath: directories.overShared,
        shadowHomePath: path.join(root, 'codex-not-there'),
      }),
      row({ instanceId: 'claude_team_a', kind: 'claude', displayName: 'Claude Team (a)', enabled: true, homePath: directories.claude }),
      row({ instanceId: 'claude_team_b', kind: 'claude', displayName: 'Claude Team (b)', enabled: true, homePath: '' }),
      row({ instanceId: 'claude_parked', kind: 'claude', displayName: 'Claude parked', enabled: false, homePath: directories.parked }),
      row({ instanceId: 'go_unmapped', kind: 'opencode-go', displayName: 'Go one', enabled: true, apiKeyEnv: 'OPENCODE_GO_ONE', authSource: 'cli' }),
      row({ instanceId: 'go_mapped', kind: 'opencode-go', displayName: 'Go two', enabled: true, apiKeyEnv: 'OPENCODE_GO_TWO' }),
      row({ instanceId: 'copilot_oauth', kind: 'github-copilot', displayName: 'Copilot', enabled: true }),
      row({ instanceId: 'copilot_home', kind: 'github-copilot', displayName: 'Copilot (work)', enabled: true }),
      row({ instanceId: 'vibe_desk', kind: 'vibe', displayName: 'Vibe', enabled: true, homePath: directories.vibe, bridge: 'acp' }),
      row({ instanceId: 'mistral_unset', kind: 'mistral', displayName: 'Mistral', enabled: true, apiKeyEnv: 'MISTRAL_API_KEY', apiKey: planted }),
      row({ instanceId: 'mistral_bound', kind: 'mistral', displayName: 'Mistral (work)', enabled: true, apiKeyEnv: 'MISTRAL_API_KEY_TWO', apiKey: planted }),
      row({
        instanceId: 'commandcode_key',
        kind: 'commandcode',
        displayName: 'Command Code',
        enabled: true,
        apiKeyEnv: 'COMMANDCODE_KEY',
        authSource: 'reference',
      }),
      row({ instanceId: 'cursor_row', kind: 'cursor', displayName: 'Cursor', enabled: true }),
      row({ instanceId: 'codex_personal', kind: 'codex', displayName: 'Codex personal again', enabled: true, homePath: directories.shared }),
      row({ instanceId: 'not a slug', kind: 'claude', displayName: 'Odd', enabled: true, homePath: '' }),
    ].join(',\n    ')}
  ]
}
`,
  )
  const kernel = yield* makeKernel([seams(), dshCompatPlugin({ home: path.join(root, 'maocode'), expose: true })]).pipe(Effect.provide(platform))
  return { root, dshHome, storeFile, kernel } as const
})

/** The failure an encoded call ended with, as its cause reads; `success` when it went through. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? 'success' : JSON.stringify(Exit.isFailure(exit) ? exit.cause : {}))

/** The first row of each DSH slug: the store's duplicate row is a later entry, and the test reads the first. */
const byInstance = <Row extends { readonly instanceId: string }>(rows: ReadonlyArray<Row>) => {
  const found = new Map<string, Row>()
  for (const row of rows) if (!found.has(row.instanceId)) found.set(row.instanceId, row)
  return found
}

const ExposedEntry = Schema.Struct({
  _tag: Schema.String,
  operation: Schema.optionalKey(Schema.String),
  cli: Schema.optionalKey(
    Schema.Struct({
      path: Schema.optionalKey(Schema.Array(Schema.String)),
      aliases: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))),
    }),
  ),
})

const listedAccounts = (kernel: KernelShape) =>
  Effect.flatMap(kernel.invokeEncoded('accounts.list', {}), output => Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ account: Account })))(output))

describe('dsh-compat: DSH account metadata, imported onto the official CLI homes', () =>
  // One platform for the whole block: the store is read, the homes are checked, and the kernel's plugins start under it.
  layer(platform)(it => {
    it.effect('a preview reads only the store: each row mapped, skipped or reserved, with the recovery, and nothing written', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, storeFile } = yield* fixture
        const preview = yield* kernel.invoke(dshAccountsImport, { dshHome })
        assert.isFalse(preview.applied)
        assert.strictEqual(preview.source, storeFile)
        const byId = byInstance(preview.rows)
        // Codex: the shared home used directly, the materialized shadow, and the DSH-managed private home.
        assert.deepInclude(byId.get('codex_personal'), { action: 'home', kind: 'codex', enabled: true, imported: false })
        assert.include(byId.get('codex_personal')?.target ?? '', 'codex-shared')
        assert.include(byId.get('codex_overlay')?.target ?? '', 'codex-shadow')
        assert.include(byId.get(`codex_work_${hex32}`)?.target ?? '', `codex_work_${hex32}`)
        // A shadow home DSH never materialized is not reusable: the row says what to do instead.
        assert.strictEqual(byId.get('codex_ghost')?.action, 'skipped')
        assert.include(byId.get('codex_ghost')?.reason ?? '', 'shadow')
        assert.include(byId.get('codex_ghost')?.hint ?? '', 'codex login')
        // Claude and Vibe map to their own homes; empty in DSH means the CLI's default, which is never guessed.
        assert.deepInclude(byId.get('claude_team_a'), { action: 'home', kind: 'claude' })
        assert.strictEqual(byId.get('claude_parked')?.enabled, false)
        assert.strictEqual(byId.get('claude_team_b')?.action, 'skipped')
        assert.include(byId.get('claude_team_b')?.hint ?? '', 'mao accounts add')
        assert.deepInclude(byId.get('vibe_desk'), { action: 'home', kind: 'vibe' })
        // OpenCode and Copilot homes are attached only when the owner names one: a Go subscription is not an API key.
        assert.strictEqual(byId.get('go_unmapped')?.action, 'skipped')
        assert.include(byId.get('go_unmapped')?.reason ?? '', 'opencode')
        assert.strictEqual(byId.get('copilot_oauth')?.action, 'skipped')
        assert.include(byId.get('copilot_oauth')?.hint ?? '', 'copilot')
        // A keyed row binds an existing secret alias or nothing: the DSH key is never resolved.
        assert.strictEqual(byId.get('mistral_unset')?.action, 'skipped')
        assert.include(byId.get('mistral_unset')?.reason ?? '', 'MISTRAL_API_KEY')
        assert.include(byId.get('commandcode_key')?.reason ?? '', 'COMMANDCODE_KEY')
        // An unsupported kind and a repeated row are reported, never overwritten.
        assert.strictEqual(byId.get('cursor_row')?.action, 'skipped')
        assert.include(byId.get('cursor_row')?.reason ?? '', 'cursor')
        // DSH ids are kept as they are, so a DSH route (claude_work_<id>/<model>) names the same account here.
        assert.strictEqual(byId.get('claude_team_a')?.account, 'claude_team_a')
        assert.strictEqual(byId.get('not a slug')?.account, 'not-a-slug')
        assert.strictEqual(byId.get('codex_personal')?.displayName, 'Codex personal')
        assert.strictEqual(preview.counts.home, 6)
        assert.strictEqual(preview.counts.imported, 0)
        assert.include(JSON.stringify(preview), 'mao dsh accounts-import --apply')
        assert.notInclude(JSON.stringify(preview), planted)
        // A preview writes nothing.
        assert.deepStrictEqual(yield* listedAccounts(kernel), [])
      }),
    )

    it.effect('apply attaches each home through accounts.add with its absolute profile dir, and a second apply changes nothing', () =>
      Effect.gen(function* () {
        const { kernel, dshHome } = yield* fixture
        const applied = yield* kernel.invoke(dshAccountsImport, { dshHome, apply: true, secrets: { mistral_bound: 'secret:MISTRAL_IMPORTED' } })
        assert.isTrue(applied.applied)
        const byId = byInstance(applied.rows)
        assert.isTrue(byId.get('codex_personal')?.imported)
        assert.strictEqual(byId.get('codex_personal')?.account, 'codex_personal')
        assert.strictEqual(byId.get('claude_team_a')?.account, 'claude_team_a')
        assert.strictEqual(applied.counts.imported, applied.counts.home + applied.counts.secret)
        assert.strictEqual(applied.counts.secret, 1)
        const accounts = new Map((yield* listedAccounts(kernel)).map(each => [each.account.id, each.account]))
        assert.strictEqual(accounts.size, applied.counts.imported)
        // Every attached account names an existing absolute home: adopted, so the CLI keeps it.
        for (const account of accounts.values()) {
          if (account.kind === 'api') continue
          assert.match(account.profileDir ?? '', /^\//u)
        }
        assert.deepInclude(accounts.get('codex_personal'), { kind: 'codex', host: 'local', enabled: true, allowExtraUsage: true })
        assert.strictEqual(accounts.get('claude_parked')?.enabled, false)
        assert.deepInclude(accounts.get('mistral_bound'), { kind: 'api', provider: 'mistral', secret: 'secret:MISTRAL_IMPORTED' })
        assert.notInclude(JSON.stringify(applied), planted)
        // The same store applied again: the same ids and directories, and no second copy of any account.
        const again = yield* kernel.invoke(dshAccountsImport, { dshHome, apply: true, secrets: { mistral_bound: 'secret:MISTRAL_IMPORTED' } })
        assert.strictEqual(again.counts.imported, 0)
        const after = yield* listedAccounts(kernel)
        assert.deepStrictEqual(after.map(each => each.account.id).sort(), [...accounts.keys()].sort())
        assert.deepStrictEqual(
          after.map(each => each.account.profileDir),
          [...accounts.values()].map(each => each.profileDir),
        )
        assert.include(JSON.stringify(again), 'already')
      }),
    )

    it.effect('an explicit Go or Copilot home mapping attaches distinct profiles without reading their contents', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, root } = yield* fixture
        const mapped = yield* kernel.invoke(dshAccountsImport, {
          dshHome,
          apply: true,
          homes: { go_mapped: `${root}/opencode-home`, copilot_home: `${root}/copilot-home` },
          secrets: { mistral_bound: 'secret:MISTRAL_IMPORTED' },
        })
        const byId = byInstance(mapped.rows)
        assert.deepInclude(byId.get('go_mapped'), { action: 'home', kind: 'opencode', imported: true, target: `${root}/opencode-home` })
        assert.deepInclude(byId.get('copilot_home'), { action: 'home', kind: 'copilot', imported: true, target: `${root}/copilot-home` })
        assert.notStrictEqual(byId.get('go_mapped')?.account, byId.get('copilot_home')?.account)
        assert.deepInclude(byId.get('mistral_bound'), { action: 'secret', kind: 'api', imported: true, target: 'secret:MISTRAL_IMPORTED' })
        assert.notInclude(JSON.stringify(mapped), planted)
        // A mapping no existing directory or alias backs is reported, not trusted.
        const unknown = yield* kernel.invoke(dshAccountsImport, {
          dshHome,
          homes: { go_unmapped: `${root}/no-such-home` },
          secrets: { commandcode_key: 'secret:NOT_SET' },
        })
        const other = byInstance(unknown.rows)
        assert.strictEqual(other.get('go_unmapped')?.action, 'skipped')
        assert.include(other.get('go_unmapped')?.reason ?? '', 'no-such-home')
        assert.strictEqual(other.get('commandcode_key')?.action, 'skipped')
        assert.include(other.get('commandcode_key')?.reason ?? '', 'NOT_SET')
      }),
    )

    it.effect('a conflicting id or home is reserved and reported, never overwritten', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, root } = yield* fixture
        yield* kernel.invokeEncoded('accounts.add', { id: 'claude_team_a', kind: 'claude', profileDir: `${root}/claude-work` })
        yield* kernel.invokeEncoded('accounts.add', { id: 'someone-else', kind: 'codex', profileDir: `${root}/codex-shadow` })
        const preview = yield* kernel.invoke(dshAccountsImport, { dshHome })
        const byId = byInstance(preview.rows)
        // The id and the home another account already holds: reported, with that account named.
        assert.strictEqual(byId.get('claude_team_a')?.action, 'conflict')
        assert.include(byId.get('claude_team_a')?.reason ?? '', 'claude_team_a')
        assert.strictEqual(byId.get('codex_overlay')?.action, 'conflict')
        assert.include(byId.get('codex_overlay')?.reason ?? '', 'someone-else')
        // The two accounts added above, plus this store's own duplicate row.
        assert.strictEqual(preview.counts.conflict, 3)
        assert.strictEqual(preview.counts.imported, 0)
        const after = new Map((yield* listedAccounts(kernel)).map(each => [each.account.id, each.account]))
        assert.strictEqual(after.size, 2)
        assert.strictEqual(after.get('claude_team_a')?.profileDir, `${root}/claude-work`)
        assert.strictEqual(after.get('someone-else')?.profileDir, `${root}/codex-shadow`)
      }),
    )

    it.effect('removing an imported account keeps the official home it was attached to', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, root } = yield* fixture
        yield* kernel.invoke(dshAccountsImport, { dshHome, apply: true })
        const removed = yield* kernel.invokeEncoded('accounts.remove', { account: 'codex_personal', confirm: true, deleteProfile: true })
        assert.deepStrictEqual(removed, { account: 'codex_personal', profileDeleted: false })
        const fs = yield* FileSystem.FileSystem
        assert.isTrue(yield* fs.exists(`${root}/codex-shared`))
        assert.isTrue(yield* fs.exists(`${root}/codex-shadow`))
      }),
    )

    it.effect('only a person at this installation may read the store or attach a home', () =>
      Effect.gen(function* () {
        const { kernel, dshHome } = yield* fixture
        const refused = yield* Effect.exit(
          kernel
            .invoke(dshAccountsImport, { dshHome, apply: true })
            .pipe(withInvocation({ participant: { id: 'agent-1', kind: 'agent' }, scope: {}, correlationId: 'agent-1' })),
        )
        const text = failureOf(refused)
        assert.notStrictEqual(text, 'success')
        assert.include(text, 'DshCompatError')
        assert.include(text, 'person')
        // The refusal lands before the store is read and before any account changes.
        assert.notInclude(text, planted)
        assert.deepStrictEqual(yield* listedAccounts(kernel), [])
        // A person at this installation is served.
        const asHuman = yield* kernel.invoke(dshAccountsImport, { dshHome }).pipe(withInvocation(human('local')))
        assert.isFalse(asHuman.applied)
        assert.strictEqual(asHuman.rows.length, 18)
      }),
    )

    it.effect('the command is one exposed tool on both spellings a DSH user reaches for', () =>
      Effect.gen(function* () {
        const { kernel } = yield* fixture
        const exposed = yield* Schema.decodeUnknownEffect(Schema.Array(ExposedEntry))(yield* kernel.invokeEncoded('tools.exposed', {}))
        const entry = exposed.find(each => each.operation === 'dsh.accountsImport')
        assert.strictEqual(entry?._tag, 'Tool')
        assert.deepStrictEqual(entry?.cli?.path, ['dsh', 'accounts-import'])
        assert.deepStrictEqual(entry?.cli?.aliases, [['accounts', 'import-dsh']])
      }),
    )
  }))
