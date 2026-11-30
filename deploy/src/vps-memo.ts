import type { MemoOptions } from 'alchemy/Command/Memo'

// The runtime the VPS entry imports; a change to any of these must re-run the deploy.
export const vpsMemo = {
  include: [
    'src/**',
    'scripts/**',
    'package.json',
    '../packages/kernel/src/**',
    '../packages/runtime/src/**',
    '../packages/transport/src/**',
    '../plugins/storage-sqlite/src/**',
    '../plugins/threads/src/**',
  ],
  lockfile: true,
} satisfies MemoOptions
