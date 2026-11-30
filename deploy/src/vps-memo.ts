import type { MemoOptions } from 'alchemy/Command/Memo'

export const vpsMemo = {
  include: [
    'src/**',
    'scripts/**',
    'package.json',
    '../../packages/kernel/src/**',
    '../../packages/runtime/src/**',
    '../../packages/transport/src/**',
    '../../plugins/storage-sqlite/src/**',
    '../../plugins/threads/src/**',
  ],
} satisfies MemoOptions
