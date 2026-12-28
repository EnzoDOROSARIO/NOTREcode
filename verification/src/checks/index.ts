import type { Check } from '../check.ts'
import { remoteEvents } from './agent-events.ts'
import { agentPlanReferences } from './agent-plan.ts'
import { claudeDefaultAdopted, claudeQuota, codexQuota, freshIsolation } from './ai-accounts.ts'
import { artifactsVisionLive } from './artifacts.ts'
import { assistX64Fallback } from './assist-x64.ts'
import { bootBudgetCheck } from './boot-budget.ts'
import { browserEngines } from './browser-engines.ts'
import { claudeProbe, claudeRuntimeTurn, codexProbe, codexRuntimeTurn, warmNoOrphans } from './clis.ts'
import { tsrsLsp, typescriptLanguageServer } from './code-intel.ts'
import { networkIsolation } from './codemode.ts'
import { dockerReal, hetznerReal, sshReal } from './compute.ts'
import { cloudflareLive, cloudflarePlan, vpsPlan } from './deploy.ts'
import { docsKeySettings } from './docs-key-settings.ts'
import { loopbackTwoProcesses } from './fleet.ts'
import { backlogGithubSync, prStewardCheck, triggersGithubPr } from './gh.ts'
import { goalsLiveRound } from './goals.ts'
import { handoffExternalCli } from './handoff.ts'
import { landerOrphans } from './lander.ts'
import { languageHostReloadRss } from './language-host.ts'
import { memoryLedger } from './memory.ts'
import { microvmLifecycle, microvmReal } from './microvm.ts'
import { anthropicCache, anthropicHaiku, deepseekCache, deepseekFlash } from './models.ts'
import { otlpCollector } from './otlp-collector.ts'
import { anyPluginOff } from './plugin-off.ts'
import { foreignBinaries } from './release.ts'
import { runsFaultSweep } from './runs.ts'
import { browserBundle } from './sdk.ts'
import { bwReal, dopplerReal, opReal, secretReal } from './secret-vaults.ts'
import { startupBudgetCheck } from './startup.ts'
import { webPluginsUnderLoad } from './web-plugins.ts'
import { webScreenshots } from './web-screenshots.ts'
import { webSearchProviderChecks } from './web-search-providers.ts'
import { braveSearch, fetchPublic, freeIndexesLive } from './web-tools.ts'

/**
 * Every periodic check, in the order the report lists them: the providers and the CLIs, the accounts they sign in with
 * and the vaults that hold their keys, the agents, the local services (LSP, code mode, the browser bundle, the docs
 * catalog), the web, then the things that need another process or another host.
 *
 * Every `Check` this package exports belongs here: a check no registry names never reaches `--dry`, so no machine ever
 * runs it and the ledger row it closes stays open (`verification/test/checks-registered.test.ts`).
 */
export const checks: ReadonlyArray<Check> = [
  deepseekFlash,
  anthropicHaiku,
  deepseekCache,
  anthropicCache,
  braveSearch,
  claudeProbe,
  codexProbe,
  claudeRuntimeTurn,
  warmNoOrphans,
  codexRuntimeTurn,
  claudeQuota,
  codexQuota,
  freshIsolation,
  claudeDefaultAdopted,
  secretReal,
  opReal,
  bwReal,
  dopplerReal,
  triggersGithubPr,
  backlogGithubSync,
  prStewardCheck,
  remoteEvents,
  agentPlanReferences,
  goalsLiveRound,
  artifactsVisionLive,
  handoffExternalCli,
  tsrsLsp,
  typescriptLanguageServer,
  networkIsolation,
  browserBundle,
  docsKeySettings,
  languageHostReloadRss,
  memoryLedger,
  startupBudgetCheck,
  bootBudgetCheck,
  runsFaultSweep,
  fetchPublic,
  freeIndexesLive,
  ...webSearchProviderChecks,
  webScreenshots,
  webPluginsUnderLoad,
  anyPluginOff,
  browserEngines,
  otlpCollector,
  loopbackTwoProcesses,
  landerOrphans,
  assistX64Fallback,
  foreignBinaries,
  dockerReal,
  sshReal,
  hetznerReal,
  microvmReal,
  microvmLifecycle,
  cloudflarePlan,
  cloudflareLive,
  vpsPlan,
]
