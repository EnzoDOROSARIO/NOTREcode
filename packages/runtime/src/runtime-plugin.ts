import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Ref, Schema } from 'effect'
import { ApprovalMode, ConfiguredParticipant, PluginLoad, PluginSourceConfig } from './config.ts'

export const Profile = Schema.Literals(['local', 'server', 'worker'])
export type Profile = typeof Profile.Type

/** What a running installation is: no secrets, only paths, switches, references and the identity local calls run as. */
export const RuntimeInfo = Schema.Struct({
  profile: Profile,
  home: Schema.String,
  project: Schema.NullOr(Schema.String),
  participant: ConfiguredParticipant,
  sqlite: Schema.String,
  plugins: Schema.Struct({ load: PluginLoad, sources: Schema.Array(PluginSourceConfig), builtin: Schema.Array(Schema.String) }),
  approvals: ApprovalMode,
  /** Milliseconds from loading config to a ready kernel with storage, plugins and recovery started. `null` while booting. */
  bootMillis: Schema.NullOr(Schema.Number),
  server: Schema.NullOr(Schema.Struct({ url: Schema.String, wsUrl: Schema.String })),
})
export type RuntimeInfo = typeof RuntimeInfo.Type

export const runtimeInfo = defineOperation({
  id: 'runtime.info',
  kind: 'query',
  description:
    'Describes the running installation: profile, home, project, the participant local calls run as, database file, plugin sources, enabled built-ins, approval mode, boot time and server address.',
  input: Schema.Struct({}),
  output: RuntimeInfo,
})

/** The runtime's own plugin; always loaded, like the plugin host's. */
export const runtimePlugin = (info: Ref.Ref<RuntimeInfo>) =>
  definePlugin({
    id: 'runtime',
    version: '0.1.0',
    operations: [runtimeInfo],
    setup: Effect.succeed([contribute(runtimeInfo).impl({ name: 'runtime', run: () => Ref.get(info) })]),
  })
