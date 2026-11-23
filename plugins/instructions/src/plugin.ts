import { contribute, definePlugin } from '@maocode/kernel'
import { Config, Effect, Option } from 'effect'
import { type InstructionDocument, instructionsList, instructionsResolve } from './contracts.ts'
import { type DiscoveryOptions, makeDiscovery } from './discovery.ts'

export type InstructionsOptions = Partial<DiscoveryOptions>

const defaults: Omit<DiscoveryOptions, 'home'> = {
  globalRoots: ['~/.config/maocode'],
  fileNames: ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md'],
  ruleDirectories: ['.claude/rules'],
  workspaceMarkers: ['.jj', '.git'],
  maxImportDepth: 4,
  externalImports: 'deny',
  maxBytes: 1024 * 1024,
  cacheCapacity: 512,
  racyWindowMillis: 2_000,
}

/**
 * `instructions.resolve` and `instructions.list` over the files on disk. Needs `FileSystem` and `Path` from the entry
 * point. The parse cache lives in the plugin's generation, so a reload starts from fresh parses.
 */
export const instructionsPlugin = (options: InstructionsOptions = {}) =>
  definePlugin({
    id: 'instructions',
    version: '1.0.0',
    operations: [instructionsResolve, instructionsList],
    setup: Effect.gen(function* () {
      const home = options.home ?? Option.getOrUndefined(yield* Config.option(Config.String('HOME')))
      const discovery = yield* makeDiscovery({ ...defaults, ...options, home })
      return [
        contribute(instructionsResolve).impl({
          name: 'files',
          run: input =>
            discovery.discover(input).pipe(
              Effect.map(found => ({
                workspaceRoot: found.workspaceRoot,
                documents: found.entries.flatMap(({ entry, content }): Array<InstructionDocument> =>
                  content === undefined || entry.hash === undefined
                    ? []
                    : [
                        {
                          path: entry.path,
                          scope: entry.scope,
                          content,
                          reason: entry.reason,
                          hash: entry.hash,
                          ...(entry.applyTo === undefined ? {} : { applyTo: entry.applyTo }),
                          ...(entry.matched === undefined ? {} : { matched: entry.matched }),
                        },
                      ],
                ),
              })),
            ),
        }),
        contribute(instructionsList).impl({
          name: 'files',
          run: input =>
            discovery
              .discover(input)
              .pipe(
                Effect.map(found => ({ workspaceRoot: found.workspaceRoot, entries: found.entries.map(item => item.entry), diagnostics: found.diagnostics })),
              ),
        }),
      ]
    }),
  })
