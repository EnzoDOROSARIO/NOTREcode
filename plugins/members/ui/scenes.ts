import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'

/**
 * Who needs approval (`plugins/members/src/ui/approvals.ts`), the thread setting Share links to (D43): the default for a
 * person who may only read it, the read in flight, a refused read, and a manager's choices with one picked, on a desktop
 * and on a phone.
 */

const access = (approvals: 'everyone' | 'by-role' | 'nobody', manage: boolean) => ({
  thread: 't1',
  org: null,
  visibility: 'shared',
  approvals,
  createdBy: 'local',
  rights: manage ? ['read', 'comment', 'queue', 'steer', 'approve', 'manage'] : ['read', 'queue', 'steer'],
  enforced: true,
  grants: [],
})

const read = (approvals: 'everyone' | 'by-role' | 'nobody', manage: boolean) => [
  { operation: 'threads.access', reply: { ok: true as const, output: access(approvals, manage) } },
]

export default defineScenes({
  plugin: 'members',
  scenes: [
    {
      id: 'members-empty',
      label: 'Someone who may not manage the thread reads the default',
      state: 'empty',
      viewport: 'desktop',
      fixtures: read('everyone', false),
    },
    { id: 'members-loading', label: 'The thread’s access is still being read', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'members-error',
      label: 'The thread’s access could not be read',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'threads.access', reply: { ok: false, error: 'OperationDenied: you cannot read this thread' } }],
    },
    {
      id: 'members-populated',
      label: 'A manager’s three choices, People who cannot approve picked',
      state: 'populated',
      viewport: 'desktop',
      fixtures: read('by-role', true),
    },
    { id: 'members-phone', label: 'The same choices on a phone', state: 'phone', viewport: 'phone', fixtures: read('everyone', true) },
  ],
})
