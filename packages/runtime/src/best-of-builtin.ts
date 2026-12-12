import { BestOfOptions as BestOfConfig } from '@notrecode/best-of/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Best-of-N (`bestof.*`). Off by default: a batch spends N model turns and N workspaces on one task, so it loads once
 * the installation asks for it (`plugins.builtin.best-of.enabled: true`). It ranks the attempts it produced and never
 * lands or merges one: the person picks, then `workspaces.integrate` or `bestof.discard` follows.
 */
export const bestOfBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'best-of',
    description: 'Fan one task out to N attempts, each in its own workspace off one base; compare diffstat, checks and cost side by side, keep one.',
    enabledByDefault: false,
    config: BestOfConfig,
    manifest: { tags: ['agents', 'vcs'], area: 'models', requires: { plugins: ['threads', 'runs', 'workspace'] }, capabilities: { operations: ['bestof.*'] } },
    load: async config => [(await loadPlugin('@notrecode/best-of')).bestOfPlugin(config)],
  })
