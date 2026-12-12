import { SelfImproveOptions } from '@notrecode/self-improve/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Self-improve (`improve.*`): collectors record friction (failed and slow calls, rejected approvals, retried runs,
 * human corrections) into the plugin's own SQLite tables; `improve.review` turns recurring signals into proposals.
 * On by default because recording spends nothing but one row per friction event; the model review, which spends tokens,
 * stays off until `review.enabled`. The config Schema lives in a settings module that imports `effect` only, and the
 * plugin is imported in `load`, so a command that never boots the runtime evaluates neither.
 */
export const selfImproveBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'self-improve',
    description: 'Self-improve: records friction (failed and slow calls, rejected approvals, retries, corrections) and proposes fixes; model review off.',
    enabledByDefault: true,
    config: SelfImproveOptions,
    manifest: { tags: ['agents', 'experimental'], area: 'models', name: 'Self-improve', capabilities: { operations: ['improve.*'] } },
    load: async config => [(await loadPlugin('@notrecode/self-improve')).makeSelfImprovePlugin(config)],
  })
