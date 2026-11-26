import {
  claudeCodeAgentId,
  claudeCodeProtocolId,
  codexAgentId,
  codexProtocolId,
  copilotAgentId,
  copilotProtocolId,
  opencodeAgentId,
  opencodeProtocolId,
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
export { claudeCodeProtocol, codexProtocol, copilotProtocol, opencodeProtocol, protocolOf } from './protocols.ts'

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
