import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { PortalListed } from '../src/contracts.ts'

/**
 * The Portals panel's scenes (`apps/web/src/web/views/islands/portals-component.ts`, plans/sandbox.md chunk A): no portal
 * on the thread, the read still in flight, a read that failed, and the two rows a thread keeps — one closed, one that ran
 * out — with the form under them. A scene answers `portals.list` and `processes.list`, so the browser showcase, the
 * screenshot runner and the TUI scene test all render the same rows through the real panel and the real `/portals` screen.
 *
 * The thread a scene draws is the viewer's own (`apps/web/sandbox/islands.ts` passes it as the island's `threadId`).
 *
 * A moment in a capture never moves, and the panel reads "how long it has left" against the browser's clock: an `open`
 * row would say `N min left` for one day and `expired` the next, so the populated scene holds the two rows whose text is
 * a state — `closed` and `expired` — and an open portal's actions are proven by `portals.effect.test.ts` instead. The
 * owner's port and process name are on the closed row (a `manage` holder sees them); the expired one is a reader's view.
 */

const now = 1_766_000_000_000
const hour = 3_600_000

const closed: PortalListed = {
  id: 'ptl_a1b2c3d4e5f6',
  thread: 't1',
  owner: 'local',
  port: 5173,
  process: 'dev-server',
  title: 'Preview the sandbox viewer',
  createdAt: now - 3 * hour,
  expiresAt: now - hour,
  closedAt: now - 2 * hour,
  status: 'closed',
}

const expired: PortalListed = {
  id: 'ptl_z9y8x7w6v5u4',
  thread: 't1',
  owner: 'pat',
  title: 'The staging build',
  createdAt: now - 26 * hour,
  expiresAt: now - 2 * hour,
  closedAt: null,
  status: 'expired',
}

const portals = (rows: ReadonlyArray<PortalListed>) => ({ ok: true as const, output: rows })

/** No managed process on this installation: the form still offers its port field. */
const noProcesses = { ok: true as const, output: [] }

export default defineScenes({
  plugin: 'portals',
  scenes: [
    {
      id: 'portals-empty',
      label: 'No portal on this thread yet',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [
        { operation: 'portals.list', reply: portals([]) },
        { operation: 'processes.list', reply: noProcesses },
      ],
    },
    { id: 'portals-loading', label: "Reading the thread's portals", state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'portals-error',
      label: 'The read failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'portals.list', reply: { ok: false, error: 'PortalsError: database is locked — check the SQLite file' } }],
    },
    {
      id: 'portals-populated',
      label: 'One closed portal and one that ran out',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [
        { operation: 'portals.list', reply: portals([closed, expired]) },
        { operation: 'processes.list', reply: noProcesses },
      ],
    },
    {
      id: 'portals-phone',
      label: "The thread's portals on a phone",
      state: 'phone',
      viewport: 'phone',
      fixtures: [
        { operation: 'portals.list', reply: portals([closed, expired]) },
        { operation: 'processes.list', reply: noProcesses },
      ],
    },
  ],
})
