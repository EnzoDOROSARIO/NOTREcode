/**
 * `@maocode/sdk/bundled`: the Promise API in one self-contained Node bundle (`node packages/sdk/build.ts`), Effect
 * included and tree-shaken. Its options take no Effect values (`platform`, `plugins`, `builtins`): the bundle carries its
 * own copy of Effect, so Layers and plugins built against yours would not match it. Effect programs import `@maocode/sdk`.
 */
import { connectLocal as connectLocalFromSources, type LocalOptions } from './local.ts'

export type BundledLocalOptions = Omit<LocalOptions, 'platform' | 'plugins' | 'builtins'>

/** `connectLocal` from `@maocode/sdk`, without the options that carry Effect values. */
export const connectLocal = (options: BundledLocalOptions = {}) => connectLocalFromSources(options)

export { connect, type ConnectOptions, errorHint, type MaocodeClient, type SdkError } from './remote.ts'
export {
  ApprovalRequired,
  Disconnected,
  InvalidInput,
  OperationDenied,
  OperationFailed,
  PlanDrift,
  ProtocolError,
  ResolutionError,
  Unauthenticated,
} from './errors.ts'
