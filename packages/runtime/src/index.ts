import { type ProfileOptions, runtimeLayer } from './profiles.ts'

export { builtin, builtinPlugins, type BuiltinManifest, type BuiltinPlugin, type RuntimeServices } from './builtins.ts'
export { OnboardingCheck, OnboardingPrompt, OnboardingStep, Permission, PluginManifest } from './manifest.ts'
export { type ActivePlugins, PluginApplyFailed, PluginControl, type PluginControlShape } from './plugin-control.ts'
export {
  ApprovalMode,
  ApprovalModes,
  ConfiguredParticipant,
  FederationSettings,
  FleetSettings,
  InstallationConfigFile,
  InvalidConfig,
  loadConfig,
  loadInstallation,
  MaocodeConfig,
  mergeConfig,
  PluginSourceName,
  ProjectConfigFile,
  RuntimeConfig,
  runtimePaths,
  SecretRef,
  ServerToken,
  TrustSettings,
} from './config.ts'
export { adminExposure, adminOperations, clientOperations, exposureOf } from './exposure.ts'
export type { MountedApp, MountedRoute } from './server.ts'
export { localInvocation, withLocalParticipant, type LocalParticipantOptions } from './participant.ts'
export { operationsExplain, PlanExplanationSchema, Profile, RuntimeInfo, runtimeInfo } from './runtime-plugin.ts'
export {
  makeProjectTrust,
  type TrustChange,
  TrustConfigFile,
  TrustError,
  TrustGrantInput,
  trustGrant,
  TrustInfo,
  TrustLevel,
  TrustLoadDirectory,
  TrustLoads,
  type TrustPolicy,
  TrustReport,
  trustRevoke,
  TrustRevokeInput,
  TrustSource,
  trustStatus,
  TrustStatusInput,
  TrustStore,
  type TrustStoreShape,
} from './trust.ts'
export { layerEnvSecrets, SecretNotFound, Secrets, type SecretsShape } from './secrets.ts'
export { Runtime, runtimeLayer, type ProfileOptions, type RuntimeShape } from './profiles.ts'

/**
 * In-process: kernel, SQLite storage, the built-ins, the plugin host on the plugin directories, and boot recovery of
 * runs. Needs `FileSystem` and `Path` (provide `NodeServices.layer` at the entry point).
 */
export const local = (options: ProfileOptions = {}) => runtimeLayer('local', options)

/** `local` plus the transport on `server.host:server.port`, authenticated by `server.tokens`, serving `server.expose`. */
export const server = (options: ProfileOptions = {}) => runtimeLayer('server', options)

/**
 * The worker profile: the built-ins without hot plugins, boot recovery or a server. A worker daemon (`mao worker join`)
 * runs `@maocode/fleet`'s outbound loop with no kernel or storage at all; this profile is where a future worker-side
 * plugin that needs the kernel loads, with plans pinned by its coordinator.
 */
export const worker = (options: ProfileOptions = {}) => runtimeLayer('worker', options)
