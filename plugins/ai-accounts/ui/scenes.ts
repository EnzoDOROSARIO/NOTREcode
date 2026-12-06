import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { FleetMachine, FleetPlan, HarnessUpdatePlan, HarnessUpdateTarget } from '../src/harness.ts'

/**
 * Settings › Harnesses as scenes (`plugins/ai-accounts/src/ui/harnesses.ts`): no harness CLI on the machine, the first
 * read in flight, the read a browser with no grant gets refused (the panel's empty shape with the owner's command), and a
 * machine with a CLI to update, one up to date, one Nix owns and one missing, beside an enrolled worker. A scene answers
 * `harness.updatePlan` and `harness.fleetPlan` with the outputs they send, so the screenshot runner renders the same
 * values through the real component. `ai-accounts-loading-harnesses` declares no fixture: its read never settles.
 */

const target = (patch: Partial<HarnessUpdateTarget> & Pick<HarnessUpdateTarget, 'provider'>): HarnessUpdateTarget => ({
  executable: patch.provider,
  resolvedPath: `/usr/local/bin/${patch.provider}`,
  realPath: `/usr/local/lib/node_modules/${patch.provider}`,
  installOwner: 'npm',
  state: 'ready',
  fromVersion: '2.1.314',
  targetVersion: '2.1.400',
  channel: 'registry latest',
  manager: 'npm',
  argv: ['/usr/local/bin/npm', 'install', '--global', '--ignore-scripts', `${patch.provider}@2.1.400`],
  effects: `Replaces the ${patch.provider} package inside /usr/local with 2.1.400 through npm; lifecycle scripts do not run.`,
  rollback: `npm install --global --ignore-scripts ${patch.provider}@2.1.314`,
  lockKey: '/usr/local',
  fingerprint: `fp-${patch.provider}`,
  hint: `Runs \`npm install\`, then re-reads ${patch.provider} to prove the version changed.`,
  ...patch,
})

const planOf = (targets: ReadonlyArray<HarnessUpdateTarget>): HarnessUpdatePlan => ({
  planId: 'plan-1',
  createdAt: 0,
  expiresAt: 600_000,
  targets,
  summary: {
    ready: targets.filter(each => each.state === 'ready').length,
    current: targets.filter(each => each.state === 'current').length,
    manual: targets.filter(each => each.state === 'manual').length,
    missing: targets.filter(each => each.state === 'missing').length,
  },
})

const fleetOf = (machines: ReadonlyArray<FleetMachine>): FleetPlan => ({
  planId: 'fleet-plan-1',
  createdAt: 0,
  expiresAt: 600_000,
  providers: null,
  targetVersion: null,
  machines,
  summary: { machines: machines.length, ready: machines.filter(machine => machine.state === 'ready').length },
})

const absent = (provider: HarnessUpdateTarget['provider']) =>
  target({
    provider,
    state: 'missing',
    installOwner: 'manual',
    resolvedPath: null,
    realPath: null,
    channel: null,
    manager: null,
    fromVersion: null,
    targetVersion: null,
    argv: [],
    lockKey: null,
    hint: `Install the ${provider} CLI, then press Check for updates.`,
  })

const machine: HarnessUpdateTarget[] = [
  target({ provider: 'claude' }),
  target({ provider: 'codex', fromVersion: '0.160.0', targetVersion: '0.160.0', state: 'current', argv: [] }),
  target({
    provider: 'opencode',
    installOwner: 'nix',
    state: 'manual',
    targetVersion: null,
    argv: [],
    lockKey: null,
    hint: 'The executable resolves inside the Nix store, which maocode never modifies: change the flake input that installs it, run `nixapply`, then re-read.',
  }),
  absent('gemini'),
]

const worker: FleetMachine = {
  peerId: 'cachyos',
  kind: 'worker',
  principal: 'installation:coordinator',
  machineId: 'cachyos-machine',
  reachable: true,
  grant: 'valid',
  state: 'ready',
  planId: 'cachyos-plan',
  targets: [target({ provider: 'claude' })],
  summary: { ready: 1, current: 0, manual: 0, missing: 0 },
  hint: '1 CLI on cachyos can be updated by its own installer.',
}

const ok = <A>(output: A) => ({ ok: true as const, output })

const refusal =
  'no grant on this machine covers web-dev: it can neither read nor update the CLIs here. — Its owner grants it here: `mao harness grant --recipient web-dev --yes` on this machine, then retry.'

export default defineScenes({
  plugin: 'ai-accounts',
  scenes: [
    {
      id: 'ai-accounts-empty-harnesses',
      label: 'No harness CLI on this machine',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [
        { operation: 'harness.updatePlan', reply: ok(planOf([absent('claude'), absent('codex')])) },
        { operation: 'harness.fleetPlan', reply: ok(fleetOf([])) },
      ],
    },
    { id: 'ai-accounts-loading-harnesses', label: 'Reading the CLI versions', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'ai-accounts-error-harnesses',
      label: 'A browser with no grant: the owner’s command to copy, and Check again',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        { operation: 'harness.updatePlan', reply: { ok: false, error: refusal } },
        { operation: 'harness.fleetPlan', reply: { ok: false, error: refusal } },
      ],
    },
    {
      id: 'ai-accounts-populated-harnesses',
      label: 'One CLI to update, one current, one Nix owns, one missing, and an enrolled worker',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [
        { operation: 'harness.updatePlan', reply: ok(planOf(machine)) },
        { operation: 'harness.fleetPlan', reply: ok(fleetOf([worker])) },
      ],
    },
    {
      id: 'ai-accounts-phone-harnesses',
      label: 'The refused read on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: [
        { operation: 'harness.updatePlan', reply: { ok: false, error: refusal } },
        { operation: 'harness.fleetPlan', reply: { ok: false, error: refusal } },
      ],
    },
  ],
})
