import { CodemodeSettings } from './contracts.ts'

/**
 * The `codemode` built-in entry, as data: code mode (`codemode.run`, `codemode.api`) and its tool modes for the agent loop. Off by
 * default: the sandbox spawns a process. `toolMode` may be set per thread; the tool-mode decorator reads it on every
 * model call through `config.resolve`.
 */
export const codemodeBuiltin = {
  id: 'codemode',
  description: 'Code mode: agents write one TypeScript program against the typed API of their tools (codemode.run, codemode.api).',
  enabledByDefault: false,
  config: CodemodeSettings,
  threadSettings: ['toolMode'],
  manifest: {
    area: 'advanced' as const,
    tags: ['agents', 'experimental'] as const,
    requires: { plugins: ['models'] },
    capabilities: { operations: ['codemode.*'] },
  },
  load: async (config: CodemodeSettings) => {
    const [{ codemodeEntryPlugin }, { codemodeToolModePlugin }, { resolveSetting }, { ToolMode }] = await Promise.all([
      import('./entry-plugin.ts'),
      import('./plugin.ts'),
      import('@notrecode/runtime-contracts/config-resolve'),
      import('./contracts.ts'),
    ])
    return [
      codemodeEntryPlugin(config),
      codemodeToolModePlugin(config, {
        threadMode: thread => resolveSetting({ key: 'codemode.toolMode', threadId: thread, schema: ToolMode, threadOnly: true }),
      }),
    ]
  },
}
