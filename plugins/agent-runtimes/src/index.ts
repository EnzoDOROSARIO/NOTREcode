import { claudeCodeAgentId, claudeCodeProtocolId, codexAgentId, codexProtocolId, type ExternalRuntimeOptions } from './contracts.ts'
import { externalAgentPlugin } from './plugin.ts'

export {
  agentExternalAccount,
  agentExternalAccountFailed,
  agentExternalRateLimits,
  claudeCodeAgentId,
  claudeCodeProtocolId,
  codexAgentId,
  codexProtocolId,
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
export { claudeCodeProtocol, codexProtocol, protocolOf } from './protocols.ts'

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
