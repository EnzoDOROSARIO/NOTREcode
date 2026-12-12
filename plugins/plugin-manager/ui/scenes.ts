import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { InstallationVersion, UpdateStatus } from '../src/contracts.ts'

/**
 * The Update NOTREcode panel's scenes (`plugins/plugin-manager/src/ui/update.ts`): a checkout that is up to date, the first
 * read in flight, a checkout the panel cannot read, and one behind its remote with the revisions it would take, on a
 * desktop and on a phone. A scene answers `installation.version` and `installation.updates`, so the viewer and the
 * capture runner draw the real panel. The plugin's other islands (plugins, packs) have no scene yet.
 */

const version: InstallationVersion = {
  version: '0.3.0',
  commit: `a1b2c3d4${'e'.repeat(32)}`,
  commitUrl: `https://github.com/astahmer/notrecode/commit/a1b2c3d4${'e'.repeat(32)}`,
  releasedAt: '2025-12-01T10:00:00Z',
  source: 'checkout',
}

const upToDate: UpdateStatus = {
  checkout: {
    directory: '/home/pat/notrecode',
    vcs: 'git',
    remote: 'origin',
    branch: 'main',
    head: 'a1b2c3d4',
    repositoryUrl: 'https://github.com/astahmer/notrecode',
  },
  behind: 0,
  ahead: 0,
  incoming: [],
  files: 0,
  installs: false,
  fetchedAt: null,
  canApply: false,
  blocked: null,
  commands: ['cd /home/pat/notrecode', 'git fetch origin main', 'git merge --ff-only origin/main', 'pnpm install', 'notre serve'],
  unavailable: null,
}

const revision = (short: string, subject: string, author: string) => ({ commit: `${short}${'0'.repeat(32)}`, short, subject, author, at: 1_764_000_000_000 })

const behind: UpdateStatus = {
  ...upToDate,
  behind: 4,
  incoming: [
    revision('yxvllqnt', 'feat(portals): list listening ports with Share instead of a raw port form', 'pat'),
    revision('tnwrytty', 'fix(ui): align the backdrop fade', 'neolectron'),
    revision('kqzmpors', 'feat(agent-browser): draw the page as a browser window', 'pat'),
    revision('wlxnvuts', 'docs(research): panel audit re-score', 'Josselin'),
  ],
  files: 23,
  installs: true,
  canApply: true,
}

const answered = <A>(output: A) => ({ ok: true as const, output })

export default defineScenes({
  plugin: 'plugin-manager',
  scenes: [
    {
      id: 'plugin-manager-update-empty',
      label: 'Up to date with its remote',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [
        { operation: 'installation.version', reply: answered(version) },
        { operation: 'installation.updates', reply: answered(upToDate) },
      ],
    },
    {
      id: 'plugin-manager-update-loading',
      label: 'Reading the checkout',
      state: 'loading',
      viewport: 'desktop',
      fixtures: [{ operation: 'installation.version', reply: answered(version) }],
    },
    {
      id: 'plugin-manager-update-error',
      label: 'A checkout the panel cannot read',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        { operation: 'installation.version', reply: answered(version) },
        {
          operation: 'installation.updates',
          reply: { ok: false, error: 'git rev-parse --short=8 HEAD exited with 128: fatal: not a git repository (or any of the parent directories): .git' },
        },
      ],
    },
    {
      id: 'plugin-manager-update-populated',
      label: 'Four revisions waiting',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [
        { operation: 'installation.version', reply: answered(version) },
        { operation: 'installation.updates', reply: answered(behind) },
      ],
    },
    {
      id: 'plugin-manager-update-phone',
      label: 'Four revisions waiting, on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: [
        { operation: 'installation.version', reply: answered(version) },
        { operation: 'installation.updates', reply: answered(behind) },
      ],
    },
  ],
})
