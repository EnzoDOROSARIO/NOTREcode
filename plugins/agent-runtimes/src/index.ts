import {
  claudeCodeAgentId,
  claudeCodeProtocolId,
  codexAgentId,
  codexProtocolId,
  copilotAgentId,
  copilotProtocolId,
  opencodeAgentId,
  opencodeProtocolId,
  vibeAgentId,
  vibeProtocolId,
  type ExternalRuntimeOptions,
} from './contracts.ts'
import { externalAgentPlugin } from './plugin.ts'

export {
  agentExternalAccount,
  agentExternalAccountFailed,
  agentExternalRateLimits,
  claudeCodeAgentId,
  claudeCodeProtocolId,
  codexAgentId,
  codexProtocolId,
  copilotAgentId,
  copilotProtocolId,
  opencodeAgentId,
  opencodeProtocolId,
  vibeAgentId,
  vibeProtocolId,
  ExternalAccountLease,
  ExternalAccountUnavailable,
  ExternalAgentDefinition,
  ExternalAgentFailure,
  ExternalEvent,
  ExternalProcessResult,
  ExternalRateLimitWindow,
  ExternalRuntimeOptions,
  ExternalTurnInput,
  ExternalTurnOutput,
  externalTurnKind,
  externalTurnKindOf,
  sessionMarkerKind,
} from './contracts.ts'
export type { ExternalProtocol } from './contracts.ts'
export { externalAgentPlugin } from './plugin.ts'
export { claudeCodeProtocol, codexProtocol, copilotProtocol, opencodeProtocol, vibeProtocol, protocolOf } from './protocols.ts'
export { vibeDefaultModel, vibeSubscriptionEnvironment } from './protocol-vibe.ts'
export { harnessVersionTargets } from './version-targets.ts'

/** Claude Code headless (`claude -p --output-format stream-json --input-format stream-json --verbose`). */
export const claudeCodeRuntime = (options: ExternalRuntimeOptions = {}) =>
  externalAgentPlugin({
    id: claudeCodeAgentId,
    description: 'Claude Code through `claude -p`, resuming its own session per thread and running in the thread workspace.',
    protocol: claudeCodeProtocolId,
    ...options,
  })

/** OpenAI Codex non-interactive (`codex exec --json`), resuming its own thread per maocode thread. */
export const codexRuntime = (options: ExternalRuntimeOptions = {}) =>
  externalAgentPlugin({
    id: codexAgentId,
    description: 'OpenAI Codex through `codex exec --json`, resuming its own thread and running in the maocode thread workspace.',
    protocol: codexProtocolId,
    ...options,
  })

/** OpenCode non-interactive (`opencode run --format json --standalone`), resuming its own session per maocode thread. */
export const opencodeRuntime = (options: ExternalRuntimeOptions = {}) =>
  externalAgentPlugin({
    id: opencodeAgentId,
    description: 'OpenCode through `opencode run --format json --standalone`, resuming its session per thread and running in the thread workspace.',
    protocol: opencodeProtocolId,
    ...options,
  })

/** GitHub Copilot non-interactive (`copilot -p --output-format json`), resuming its own session per maocode thread. */
export const copilotRuntime = (options: ExternalRuntimeOptions = {}) =>
  externalAgentPlugin({
    id: copilotAgentId,
    description: 'GitHub Copilot through `copilot -p --output-format json`, resuming its session per thread and running in the thread workspace.',
    protocol: copilotProtocolId,
    ...options,
  })

/**
 * Mistral Vibe non-interactive (`vibe -p --output streaming --output-dir`), resuming its session per maocode thread. Its
 * default model is DeepSeek V4.1 Flash, asked for per turn; `model` overrides it and never touches the user's config.
 */
export const vibeRuntime = (options: ExternalRuntimeOptions = {}) =>
  externalAgentPlugin({
    id: vibeAgentId,
    description: 'Mistral Vibe through `vibe -p --output streaming`, resuming its session per thread and running in the thread workspace.',
    protocol: vibeProtocolId,
    ...options,
  })
