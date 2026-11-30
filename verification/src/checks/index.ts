import type { Check } from '../check.ts'
import { claudeQuota, codexQuota } from './ai-accounts.ts'
import { remoteEvents } from './agent-events.ts'
import { assistX64Fallback } from './assist-x64.ts'
import { claudeProbe, claudeRuntimeTurn, codexProbe } from './clis.ts'
import { networkIsolation } from './codemode.ts'
import { dockerReal, hetznerReal, sshReal } from './compute.ts'
import { tsrsLsp, typescriptLanguageServer } from './code-intel.ts'
import { cloudflarePlan, vpsPlan } from './deploy.ts'
import { loopbackTwoProcesses } from './fleet.ts'
import { backlogGithubSync, prStewardCheck, triggersGithubPr } from './gh.ts'
import { machineHandoff } from './machine-handoff.ts'
import { memoryGrowth, memoryLedger } from './memory.ts'
import { microvmLifecycle, microvmReal } from './microvm.ts'
import { anthropicHaiku, deepseekFlash } from './models.ts'
import { otlpCollector } from './otlp-collector.ts'
import { foreignBinaries } from './release.ts'
import { runsFaultSweep } from './runs.ts'
import { featureMap, smoke } from './scratch.ts'
import { browserBundle } from './sdk.ts'
import { startupBudgetCheck } from './startup.ts'
import { braveSearch, fetchPublic } from './web-tools.ts'

/**
 * Every periodic check, in the order the report lists them: providers, CLIs and accounts, the harness on a real CLI,
 * the local services (LSP, code mode, the browser bundle), then the things that need another process or another host.
 */
export const checks: ReadonlyArray<Check> = [
  deepseekFlash,
  anthropicHaiku,
  braveSearch,
  claudeProbe,
  codexProbe,
  claudeRuntimeTurn,
  claudeQuota,
  codexQuota,
  triggersGithubPr,
  backlogGithubSync,
  prStewardCheck,
  remoteEvents,
  tsrsLsp,
  typescriptLanguageServer,
  networkIsolation,
  browserBundle,
  featureMap,
  smoke,
  memoryLedger,
  memoryGrowth,
  startupBudgetCheck,
  runsFaultSweep,
  fetchPublic,
  otlpCollector,
  loopbackTwoProcesses,
  machineHandoff,
  assistX64Fallback,
  foreignBinaries,
  dockerReal,
  sshReal,
  hetznerReal,
  microvmReal,
  microvmLifecycle,
  cloudflarePlan,
  vpsPlan,
]
