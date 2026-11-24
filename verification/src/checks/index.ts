import type { Check } from '../check.ts'
import { claudeQuota, codexQuota } from './ai-accounts.ts'
import { remoteEvents } from './agent-events.ts'
import { claudeProbe, claudeRuntimeTurn, codexProbe } from './clis.ts'
import { networkIsolation } from './codemode.ts'
import { tsrsLsp, typescriptLanguageServer } from './code-intel.ts'
import { cloudflarePlan, vpsPlan } from './deploy.ts'
import { loopbackTwoProcesses } from './fleet.ts'
import { anthropicHaiku, deepseekFlash } from './models.ts'
import { browserBundle } from './sdk.ts'

/**
 * Every periodic check, in the order the report lists them: providers, CLIs and accounts, the harness on a real CLI,
 * the local services (LSP, code mode, the browser bundle), then the things that need another process or another host.
 */
export const checks: ReadonlyArray<Check> = [
  deepseekFlash,
  anthropicHaiku,
  claudeProbe,
  codexProbe,
  claudeRuntimeTurn,
  claudeQuota,
  codexQuota,
  remoteEvents,
  tsrsLsp,
  typescriptLanguageServer,
  networkIsolation,
  browserBundle,
  loopbackTwoProcesses,
  cloudflarePlan,
  vpsPlan,
]
