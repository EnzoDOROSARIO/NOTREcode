import { definePlugin } from '@maocode/kernel'
import { operations as agentLoopOperations } from '@maocode/agent-loop/contracts'
import {
  capabilitiesAccept,
  capabilitiesGrant,
  capabilitiesList,
  capabilitiesRevoke,
  hostingExport,
  hostingImport,
  identitiesEnsure,
  installationInfo,
  resourcesAnnounce,
  resourcesResolve,
  revocationsAccept,
} from '@maocode/federation/contracts'
import { fleetEnroll, fleetRun, fleetWorkers, testsPlan, testsRun } from '@maocode/fleet/contracts'
import { instructionsList, instructionsResolve } from '@maocode/instructions/contracts'
import { operations as memoryOperations } from '@maocode/memory/contracts'
import { modelsInvoke, modelsList } from '@maocode/models/contracts'
import { decisionsRecent, usageRecord, usageReport } from '@maocode/observability'
import { runtimeInfo } from '@maocode/runtime'
import {
  runsApprove,
  runsCancel,
  runsGet,
  runsKinds,
  runsList,
  runsPause,
  runsRecover,
  runsReject,
  runsResume,
  runsRetry,
  runsStart,
  runsWatch,
} from '@maocode/runs'
import {
  messagesList,
  messagesSend,
  messagesWatch,
  presenceGet,
  threadsArchive,
  threadsCreate,
  threadsGet,
  threadsList,
  threadsRename,
  threadsUnarchive,
  threadsWatch,
} from '@maocode/threads/contracts'
import { approvalOperations, toolOperations } from '@maocode/tools-core/contracts'
import { workspaceOperations } from '@maocode/workspace-jj/contracts'
import { Effect } from 'effect'

/**
 * Every operation contract the CLI can reach, without a single implementation or plugin module: `mao ops` boots this
 * registry and lists it, so listing costs no storage, no model provider, no tools and no agent loop.
 * Implementations come from the real plugins in the profile a command boots (see `profile.ts`).
 */
const cliContracts = [
  runtimeInfo,
  threadsCreate,
  threadsGet,
  threadsList,
  threadsWatch,
  threadsRename,
  threadsArchive,
  threadsUnarchive,
  messagesSend,
  messagesList,
  messagesWatch,
  presenceGet,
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
  usageRecord,
  usageReport,
  decisionsRecent,
  modelsList,
  modelsInvoke,
  ...toolOperations,
  ...approvalOperations,
  instructionsResolve,
  instructionsList,
  ...memoryOperations,
  ...workspaceOperations,
  ...agentLoopOperations,
  installationInfo,
  identitiesEnsure,
  capabilitiesGrant,
  capabilitiesRevoke,
  capabilitiesAccept,
  capabilitiesList,
  resourcesAnnounce,
  resourcesResolve,
  hostingExport,
  hostingImport,
  revocationsAccept,
  fleetEnroll,
  fleetWorkers,
  testsPlan,
  testsRun,
  fleetRun,
]

export const contractsPlugin = definePlugin({
  id: 'cli-contracts',
  version: '0.1.0',
  operations: cliContracts,
  setup: Effect.succeed([]),
})
