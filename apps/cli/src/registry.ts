import { activityList } from '@maocode/activity/contracts'
import { definePlugin } from '@maocode/kernel'
import { operations as agentLoopOperations } from '@maocode/agent-loop/contracts'
import { operations as assistOperations } from '@maocode/assist/contracts'
import { agentContext } from '@maocode/agent-loop/context'
import { agentMode, agentPlanApprove } from '@maocode/agent-loop/modes'
import { operations as budgetsOperations } from '@maocode/budgets/contracts'
import { checkpointOperations } from '@maocode/checkpoints/contracts'
import { codeIntelOperations } from '@maocode/code-intel/contracts'
import { operations as configOperations } from '@maocode/config/contracts'
import { operations as federationOperations } from '@maocode/federation/contracts'
import { computeFork, computeGet, computeList, computeProviders, computeProvision, computeRelease } from '@maocode/compute/contracts'
import { microvmImageBuild, microvmProbe } from '@maocode/compute-microvm/contracts'
import { fleetEnroll, fleetRun, fleetWorkers, testsPlan, testsRun } from '@maocode/fleet/contracts'
import { operations as draftsOperations } from '@maocode/drafts/contracts'
import { operations as dropOperations } from '@maocode/drop/contracts'
import { operations as inboxOperations } from '@maocode/inbox/contracts'
import { instructionsList, instructionsResolve } from '@maocode/instructions/contracts'
import { operations as integrationQueueOperations } from '@maocode/integration-queue/contracts'
import { operations as mcpOperations } from '@maocode/mcp/contracts'
import { operations as memoryOperations } from '@maocode/memory/contracts'
import { modelsInvoke, modelsList } from '@maocode/models/contracts'
import { decisionsRecent, usageRecord, usageReport } from '@maocode/observability/contracts'
import { operations as pluginManagerOperations } from '@maocode/plugin-manager/contracts'
import { operations as portalsOperations } from '@maocode/portals/contracts'
import { processOperations } from '@maocode/processes/contracts'
import { promptsList, promptsRemove, promptsSave } from '@maocode/prompt-stash/contracts'
import { operations as pairingOperations } from '@maocode/pairing/contracts'
import { operations as relayOperations } from '@maocode/relay/contracts'
import { secretsList } from '@maocode/runtime-contracts/secrets'
import {
  secretsBackendGet,
  secretsBackendNames,
  secretsBackendRemove,
  secretsBackendSet,
  secretBackends,
  secretsRemove,
  secretsSet,
} from '@maocode/runtime-contracts/secret-backends'
import { operations as skillsOperations } from '@maocode/skills/contracts'
import { operations as sessionsOperations } from '@maocode/sessions/contracts'
import { operations as sessionsSettingsOperations } from '@maocode/sessions/settings-contracts'
import { operationsContracts, operationsExplain, runtimeInfo, trustGrant, trustRevoke, trustStatus } from '@maocode/runtime'
import {
  runsApprove,
  runsCancel,
  runsGet,
  runsKinds,
  runsList,
  runsPause,
  runsRecover,
  runsReject,
  runsSignal,
  runsResume,
  runsRetry,
  runsStart,
  runsWatch,
} from '@maocode/runs/contracts'
import { operations as spacesOperations } from '@maocode/spaces/contracts'
import { operations as threadsOperations } from '@maocode/threads/contracts'
import { operations as triggersOperations } from '@maocode/triggers/contracts'
import { operations as delegationOperations } from '@maocode/delegation/contracts'
import { operations as handoffOperations } from '@maocode/handoff/contracts'
import { envelopeOperations, reviewOperations } from '@maocode/reviews/contracts'
import { approvalOperations, toolOperations } from '@maocode/tools-core/contracts'
import { workspaceOperations } from '@maocode/workspace-jj/contracts'
import { watchtowerOperations } from '@maocode/watchtower/contracts'
import { operations as webmcpOperations } from '@maocode/webmcp/contracts'
import { Effect } from 'effect'

/**
 * Every operation contract the CLI can reach, without a single implementation or plugin module: `mao ops` boots this
 * registry and lists it, so listing costs no storage, no model provider, no tools and no agent loop. Plugins that
 * publish an `operations` array contribute it whole, so a new contract shows up here without an edit.
 * Implementations come from the real plugins in the profile a command boots (see `profile.ts`).
 */
const cliContracts = [
  ...configOperations,
  runtimeInfo,
  operationsExplain,
  operationsContracts,
  trustStatus,
  trustGrant,
  trustRevoke,
  ...threadsOperations,
  ...spacesOperations,
  runsStart,
  runsResume,
  runsRetry,
  runsPause,
  runsCancel,
  runsApprove,
  runsReject,
  runsGet,
  runsList,
  runsWatch,
  runsKinds,
  runsRecover,
  runsSignal,
  usageRecord,
  usageReport,
  decisionsRecent,
  activityList,
  ...budgetsOperations,
  modelsList,
  modelsInvoke,
  ...toolOperations,
  ...approvalOperations,
  instructionsResolve,
  instructionsList,
  ...memoryOperations,
  ...relayOperations,
  ...pairingOperations,
  ...assistOperations,
  ...workspaceOperations,
  ...integrationQueueOperations,
  ...inboxOperations,
  ...draftsOperations,
  ...dropOperations,
  ...mcpOperations,
  ...checkpointOperations,
  ...processOperations,
  ...pluginManagerOperations,
  ...portalsOperations,
  ...codeIntelOperations,
  ...agentLoopOperations,
  agentContext,
  agentMode,
  agentPlanApprove,
  ...federationOperations,
  fleetEnroll,
  fleetWorkers,
  testsPlan,
  testsRun,
  fleetRun,
  computeProviders,
  computeProvision,
  computeList,
  computeGet,
  computeRelease,
  computeFork,
  microvmProbe,
  microvmImageBuild,
  ...watchtowerOperations,
  ...webmcpOperations,
  ...sessionsOperations,
  ...sessionsSettingsOperations,
  ...triggersOperations,
  ...delegationOperations,
  ...handoffOperations,
  ...reviewOperations,
  ...envelopeOperations,
  ...skillsOperations,
  secretsList,
  secretBackends,
  secretsSet,
  secretsRemove,
  secretsBackendGet,
  secretsBackendNames,
  secretsBackendSet,
  secretsBackendRemove,
  promptsList,
  promptsSave,
  promptsRemove,
]

export const contractsPlugin = definePlugin({
  id: 'cli-contracts',
  version: '0.1.0',
  operations: cliContracts,
  setup: Effect.succeed([]),
})
