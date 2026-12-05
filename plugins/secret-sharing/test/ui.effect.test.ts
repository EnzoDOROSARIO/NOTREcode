import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { startInstallation } from '@maocode/federation/node'
import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { layerEnvSecrets } from '@maocode/runtime-contracts/secrets'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import type { Grant } from '../src/contracts.ts'
import { makeSecretSharingPlugin } from '../src/index.ts'
import Island, { ApproveGrant, LoadSecrets, PreviewStop, SecretsEvents, SecretsMessage, SecretsNoDeps, ShareSecret, StopSharing } from '../src/ui/secrets.ts'

/**
 * The Secrets page: every alias with a "Shared with" column, the share form, the approval card for a grant someone else
 * proposed, and the two-step stop. The scenes drive the component; `sharing.test.ts` proves the operations behind it.
 */

const worker = 'did:key:z6MkhqYWyttFkKKoCiFn718qpMzfEmnMrQKgtppHrFnw3dQP'

const grant = (fields: Partial<Grant> & Pick<Grant, 'id' | 'secret'>): Grant => ({
  machine: worker,
  machineLabel: 'cachyos',
  scope: 'bridge',
  state: 'active',
  note: null,
  proposedBy: 'local',
  createdAt: 1_767_225_600_000,
  approvedAt: 1_767_225_600_000,
  approvedBy: 'local',
  revokedAt: null,
  lastUsedAt: null,
  ...fields,
})

const discord = grant({ id: 'sgr_discord', secret: 'DISCORD_TOKEN' })
const asked = grant({ id: 'sgr_asked', secret: 'OPENAI_API_KEY', scope: 'fleet', state: 'proposed', proposedBy: 'claude', approvedAt: null, approvedBy: null })

const secrets = [
  { alias: 'DISCORD_TOKEN', state: 'set' as const, store: 'keychain' },
  { alias: 'OPENAI_API_KEY', state: 'set' as const, store: 'file' },
  { alias: 'GITHUB_TOKEN', state: 'missing' as const, store: null },
]

const inRow = (alias: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-secret', alias), locator)

const opened = (grants: ReadonlyArray<Grant> = [discord]) =>
  Effect.map(HtmlScene.make(SecretsNoDeps, {}), s => s.resolve(LoadSecrets, SecretsMessage.Loaded({ secrets, grants: [...grants] })))

const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  input: Schema.Struct({ slot: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Unknown),
})

const uiSeam = definePlugin({
  id: 'ui-seam-fixture',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  source: Schema.Struct({ module: Schema.String }),
})

describe('Secrets page', () => {
  it.live('the plugin contributes the Secrets panel kind, drawn by its own island', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-secret-sharing-ui-' })
        const plugin = makeSecretSharingPlugin()
        const secretsLayer = layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))))
        const installation = yield* startInstallation({
          databasePath: path.join(directory, 'ui.sqlite'),
          plugins: [
            uiSeam,
            definePlugin({
              id: plugin.id,
              version: plugin.version,
              operations: plugin.operations ?? [],
              setup: plugin.setup.pipe(Effect.provide(secretsLayer)),
            }),
          ],
        })
        const entries = yield* installation.kernel.invoke(uiContributions, {})
        const panels = entries.flatMap(entry => {
          const decoded = Schema.decodeUnknownOption(PanelKind)(entry)
          return decoded._tag === 'Some' && decoded.value.plugin === 'secret-sharing' ? [decoded.value] : []
        })
        assert.deepStrictEqual(
          panels.map(panel => [panel.id, panel.title, panel.source.module]),
          [['secrets', 'Secrets', '@maocode/secret-sharing/ui/secrets']],
        )
        assert.isDefined(Island.component)
        assert.strictEqual(Island.events, SecretsEvents)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('scene: each alias has a row, its machines in the Shared with column, and Not shared otherwise', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(inRow('DISCORD_TOKEN', Locator.attr('data-secret-grant', discord.id)))
        .toHaveText(/cachyos.*· bridge/)
        .expect(inRow('DISCORD_TOKEN', Locator.attr('data-secret-state')))
        .toHaveText('set · keychain')
        .expect(inRow('OPENAI_API_KEY', Locator.attr('data-secret-shared', '0')))
        .toHaveText('Not shared')
        .expect(inRow('GITHUB_TOKEN', Locator.attr('data-secret-state')))
        .toHaveText('not set')
        .expect(Locator.attr('data-secret-approvals'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Share on a row opens the form for that secret, and sharing proposes and approves in one decision', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const shared = grant({ id: 'sgr_new', secret: 'OPENAI_API_KEY', machineLabel: 'mini', scope: 'agent' })
      s.click(inRow('OPENAI_API_KEY', Locator.attr('data-secret-action', 'share')))
        .expect(Locator.attr('data-share-problem'))
        .toHaveText(/mao federation id/)
        .type(Locator.attr('id', 'share-machine'), worker)
        .type(Locator.attr('id', 'share-label'), 'mini')
        .type(Locator.attr('id', 'share-scope'), 'agent')
        .expect(Locator.attr('data-share-problem'))
        .toBeAbsent()
        .fire(Locator.attr('id', 'secret-share-form'), 'submit')
        .expectExact(ShareSecret.make({ draft: { secret: 'OPENAI_API_KEY', machine: worker, label: 'mini', scope: 'agent' } }))
        .resolve(ShareSecret, SecretsMessage.Shared({ grant: shared }))
        .expect(Locator.attr('id', 'secret-share-form'))
        .toBeAbsent()
        .expect(inRow('OPENAI_API_KEY', Locator.attr('data-secret-grant', 'sgr_new')))
        .toHaveText(/mini.*· agent/)
        .expect(Locator.attr('id', 'secrets-notice'))
        .toHaveText('OPENAI_API_KEY is shared with mini for agent runs.')
    }),
  )

  it.effect('scene: a grant an agent proposed waits in an approval card until the person approves it', () =>
    Effect.gen(function* () {
      const s = yield* opened([discord, asked])
      s.expect(Locator.attr('data-secret-approval', asked.id))
        .toHaveText(/claude asks to share OPENAI_API_KEY with cachyos for fleet runs/)
        .expect(inRow('OPENAI_API_KEY', Locator.attr('data-secret-shared', '0')))
        .toExist()
        .click(Locator.inside(Locator.attr('data-secret-approval', asked.id), Locator.attr('data-secret-action', 'approve')))
        .expectExact(ApproveGrant.make({ id: asked.id }))
        .resolve(ApproveGrant, SecretsMessage.Approved({ grant: { ...asked, state: 'active', approvedBy: 'local' } }))
        .expect(Locator.attr('data-secret-approval', asked.id))
        .toBeAbsent()
        .expect(inRow('OPENAI_API_KEY', Locator.attr('data-secret-grant', asked.id)))
        .toExist()
    }),
  )

  it.effect('scene: stopping a share previews how many running processes stop, then revokes on confirm', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(inRow('DISCORD_TOKEN', Locator.attr('data-secret-action', 'stop')))
        .expectExact(PreviewStop.make({ id: discord.id }))
        .resolve(PreviewStop, SecretsMessage.StopPreviewed({ id: discord.id, leases: 1 }))
        .expect(Locator.attr('data-secret-confirm', discord.id))
        .toHaveText(/Stop sharing DISCORD_TOKEN with cachyos\? 1 running process stops\./)
        .click(Locator.attr('data-secret-action', 'confirm-stop'))
        .expectExact(StopSharing.make({ id: discord.id }))
        .resolve(StopSharing, SecretsMessage.Stopped({ grant: { ...discord, state: 'revoked' }, leases: 1 }))
        .expect(inRow('DISCORD_TOKEN', Locator.attr('data-secret-shared', '0')))
        .toHaveText('Not shared')
        .expect(Locator.attr('data-secret-confirm', discord.id))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed read says why with a Retry, and never claims there are no secrets', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsNoDeps, {})
      s.resolve(LoadSecrets, SecretsMessage.Failed({ message: 'secrets.grants.list is not available' }))
        .expect(Locator.attr('id', 'secrets-error'))
        .toHaveAttribute('role', 'alert')
        .expect(Locator.attr('data-secrets-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: two Secrets panels keep their own form (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened()
      one.click(inRow('DISCORD_TOKEN', Locator.attr('data-secret-action', 'share')))
      one.expect(Locator.attr('id', 'secret-share-form')).toExist()
      two.expect(Locator.attr('id', 'secret-share-form')).toBeAbsent()
    }),
  )
})
