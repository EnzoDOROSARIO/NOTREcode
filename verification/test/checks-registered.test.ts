import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Check } from '../src/check.ts'
import * as agentEvents from '../src/checks/agent-events.ts'
import * as agentPlan from '../src/checks/agent-plan.ts'
import * as aiAccounts from '../src/checks/ai-accounts.ts'
import * as artifacts from '../src/checks/artifacts.ts'
import * as assistX64 from '../src/checks/assist-x64.ts'
import * as bootBudget from '../src/checks/boot-budget.ts'
import * as browserEngines from '../src/checks/browser-engines.ts'
import * as clis from '../src/checks/clis.ts'
import * as codeIntel from '../src/checks/code-intel.ts'
import * as codemode from '../src/checks/codemode.ts'
import * as compute from '../src/checks/compute.ts'
import * as deploy from '../src/checks/deploy.ts'
import * as docsKeySettings from '../src/checks/docs-key-settings.ts'
import * as fleet from '../src/checks/fleet.ts'
import * as gh from '../src/checks/gh.ts'
import * as goals from '../src/checks/goals.ts'
import * as handoff from '../src/checks/handoff.ts'
import * as index from '../src/checks/index.ts'
import * as languageHost from '../src/checks/language-host.ts'
import * as machineHandoff from '../src/checks/machine-handoff.ts'
import * as memory from '../src/checks/memory.ts'
import * as microvm from '../src/checks/microvm.ts'
import * as models from '../src/checks/models.ts'
import * as otlpCollector from '../src/checks/otlp-collector.ts'
import * as release from '../src/checks/release.ts'
import * as runs from '../src/checks/runs.ts'
import * as scratch from '../src/checks/scratch.ts'
import * as sdk from '../src/checks/sdk.ts'
import * as secretVaults from '../src/checks/secret-vaults.ts'
import * as startup from '../src/checks/startup.ts'
import * as threadSwitch from '../src/checks/thread-switch.ts'
import * as webPlugins from '../src/checks/web-plugins.ts'
import * as webScreenshots from '../src/checks/web-screenshots.ts'
import * as webSearchProviders from '../src/checks/web-search-providers.ts'
import * as webTools from '../src/checks/web-tools.ts'

/**
 * Every module under `verification/src/checks/`, by file name. A check nobody registers is a claim nobody proves: it
 * never reaches `--dry`, never runs in CI, and the ledger row it closes stays open, so the registry has to name every
 * check its own package exports. The list is explicit and the directory is read back, so a new file cannot be forgotten
 * here either.
 */
const modules = {
  'agent-events.ts': agentEvents,
  'agent-plan.ts': agentPlan,
  'ai-accounts.ts': aiAccounts,
  'artifacts.ts': artifacts,
  'assist-x64.ts': assistX64,
  'boot-budget.ts': bootBudget,
  'browser-engines.ts': browserEngines,
  'clis.ts': clis,
  'code-intel.ts': codeIntel,
  'codemode.ts': codemode,
  'compute.ts': compute,
  'deploy.ts': deploy,
  'docs-key-settings.ts': docsKeySettings,
  'fleet.ts': fleet,
  'gh.ts': gh,
  'goals.ts': goals,
  'handoff.ts': handoff,
  'index.ts': index,
  'language-host.ts': languageHost,
  'machine-handoff.ts': machineHandoff,
  'memory.ts': memory,
  'microvm.ts': microvm,
  'models.ts': models,
  'otlp-collector.ts': otlpCollector,
  'release.ts': release,
  'runs.ts': runs,
  'scratch.ts': scratch,
  'sdk.ts': sdk,
  'secret-vaults.ts': secretVaults,
  'startup.ts': startup,
  'thread-switch.ts': threadSwitch,
  'web-plugins.ts': webPlugins,
  'web-screenshots.ts': webScreenshots,
  'web-search-providers.ts': webSearchProviders,
  'web-tools.ts': webTools,
}

/** A check, as the registry and the runner read one: an `id`, the requirement it declares, and the program that runs. */
const isCheck = (value: unknown): value is Check => typeof value === 'object' && value !== null && 'id' in value && 'run' in value && 'requires' in value

/** Every check those modules export, whether each exports them one by one or as an array of them. */
const exported: ReadonlyArray<Check> = Object.values(modules)
  .flatMap(module => Object.values(module))
  .flatMap(value => (Array.isArray(value) ? value : [value]))
  .filter(isCheck)

describe('the periodic check registry', () => {
  it('names every check its package exports', () => {
    const registered = new Set(index.checks.map(check => check.id))
    const unregistered = exported.map(check => check.id).filter(id => !registered.has(id))
    assert.deepStrictEqual(unregistered, [])
  })

  it.layer(NodeServices.layer)(it => {
    it.effect('scans the directory this test lists', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = path.resolve(import.meta.dirname, '../src/checks')
        const files = (yield* fs.readDirectory(directory)).filter(file => file.endsWith('.ts')).sort()
        assert.deepStrictEqual(files, Object.keys(modules).sort())
      }),
    )
  })
})
