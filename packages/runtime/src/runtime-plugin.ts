import { contribute, CurrentInvocation, defineOperation, definePlugin, Kernel, ResolutionError } from '@maocode/kernel'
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

/** The kernel's `PlanExplanation` as a Schema, so the plan of any operation can cross the CLI and the transport. */
export const PlanExplanationSchema = Schema.Struct({
  operationId: Schema.String,
  generation: Schema.Number,
  planHash: Schema.String,
  direct: Schema.Boolean,
  steps: Schema.Array(
    Schema.Struct({
      contribution: Schema.String,
      plugin: Schema.String,
      phase: Schema.String,
      scope: Schema.String,
      band: Schema.optionalKey(Schema.String),
      placedBy: Schema.Array(Schema.String),
    }),
  ),
  impl: Schema.Struct({
    winner: Schema.String,
    previous: Schema.optionalKey(Schema.String),
    shadowed: Schema.Array(Schema.Struct({ contribution: Schema.String, lostBecause: Schema.String })),
  }),
  skipped: Schema.Array(Schema.Struct({ contribution: Schema.String, why: Schema.String })),
})

export const operationsExplain = defineOperation({
  id: 'operations.explain',
  kind: 'query',
  description:
    'Explains the plan an operation resolves to for the caller in the current generation: the winning implementation, what it shadowed, every guard, decorator and observer in order and why it sits there, and contributions skipped for this caller. Pass `input` to resolve match keys the way that input would.',
  input: Schema.Struct({ operation: Schema.String, input: Schema.optionalKey(Schema.Unknown) }),
  output: PlanExplanationSchema,
  error: ResolutionError,
})

/** The runtime's own plugin; always loaded, like the plugin host's. */
export const runtimePlugin = (info: Ref.Ref<RuntimeInfo>) =>
  definePlugin({
    id: 'runtime',
    version: '0.1.0',
    operations: [runtimeInfo, operationsExplain],
    setup: Effect.succeed([
      contribute(runtimeInfo).impl({ name: 'runtime', run: () => Ref.get(info) }),
      contribute(operationsExplain).impl({
        name: 'runtime',
        run: request =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const operation = yield* kernel.operation(request.operation)
            // Explained for the caller: participant-matched contributions (an agent-only redaction) show as applied or skipped.
            return yield* kernel.explain(operation, yield* CurrentInvocation, request.input)
          }),
      }),
    ]),
  })
